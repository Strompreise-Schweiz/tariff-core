/**
 * products of a yearly file: which tariffs a customer has together, such as an energy and a grid
 * tariff. Only ids, nothing is summed, and every tariff stays in tariffs as published.
 *
 * The product "standard" is the basic supply of a household: the electricity and the grid tariff
 * the utility marks with standardBasegroup (VSE 1.0.1). VSE has no field for its metering tariff and its
 * regional fees, so those are read from the names; derived lists them. What the names do not tell is
 * left out. Every other product, such as a dynamic one, comes from curation/<year>.json. No Node APIs.
 */
import { compareText } from "./json.ts";
import { usualMetering } from "./metering.ts";
import type { CuratedProduct, PublishedProduct, Issue, Product, ProductComponent, RegionalTax, Tariff, TariffDocument, TariffType } from "./types.ts";

const HOUSEHOLD_LEVEL = 7;

/** A level other than low voltage, in a name or customer group. "sauf MT" means everyone else. */
const OTHER_LEVEL = /\b(NE|NR|N)[ -]?[1-6]\b|(netzebene|livello di rete|niveau de réseau) ?[1-6]\b|mittelsp|hochsp|(?<!sauf )\b(MS|HS|MT|HT)\b|HS\d|moyenne tension|media tensione|\b16 ?kV/i;
/** Not a household with one ordinary meter. */
const OTHER_USE = /baustrom|\bbau\b|temporär|temporary|provisoire|provvisori|chantier|beleuchtung|éclairage public|illuminazione|unterbr|zweitzähler|compteurs? secondaire|ungemessen|pauschal|ladestation|grossbezüger|grosskunden|grandi consumatori|marktkunden/i;
const SECOND_METER = /zweitzähler|compteurs? secondaire/i;
/** From an amount upwards: "ab 100'000 kWh", "> 40A", "über 500 MWh". */
const LARGE = /(\bab|über|grösser( als)?|mehr als|plus de|oltre|>=?|≥) ?\d/i;
const BUSINESS = /gewerbe|industrie|\bKMU\b|profession|business|industrial|geschäftskunden/i;
/** A customer group that includes households, whatever else it names. */
const WITH_HOUSEHOLDS = /haushalt|privat|\balle\b|\btous\b|\btutti\b|basis|grundversorgung|particulier|client de base|\bcasa\b/i;
/** A fee for energy policy is paid on top of the concession fee, not instead of it. */
const ENERGY_FEE = /fonds|klimarappen|förder|energieabgabe|redevance énergie|énergétique/i;

interface Fee {
  tariff: Tariff;
  entries: RegionalTax[];
}

const commentOf = (tax: RegionalTax) => String(tax.municipalityComment ?? tax.cantonComment ?? "").trim();
const pricesOf = (tax: RegionalTax) => JSON.stringify([tax.cantonBase, tax.cantonEnergy, tax.municipalityBase, tax.municipalityEnergy]);
const samePrices = (fees: Fee[]) => new Set(fees.map((f) => f.entries.map(pricesOf).sort(compareText).join())).size === 1;

/** Entries of one tariff at one location are parts of the fee and add up. An exact repetition counts once. */
export function distinctTaxes(entries: RegionalTax[]): RegionalTax[] {
  return [...new Map(entries.map((tax) => [commentOf(tax) + pricesOf(tax), tax])).values()];
}

function isForHouseholds({ tariff, entries }: Fee): boolean {
  const name = tariff.tariffName;
  if (OTHER_LEVEL.test(name) || OTHER_USE.test(name) || LARGE.test(name)) return false;
  if (entries.every((tax) => LARGE.test(commentOf(tax)) || OTHER_USE.test(commentOf(tax)))) return false;
  const group = String(tariff.customerType ?? "");
  return WITH_HOUSEHOLDS.test(group) || ![OTHER_LEVEL, OTHER_USE, LARGE, BUSINESS].some((rule) => rule.test(group));
}

/** The words of a name, without the mark of a price list at its end: "(A)", "(3)". */
const words = (text: string) => new Set(text.toLowerCase().replace(/\(\w\)/g, " ").match(/[\p{L}\p{N}]+\+?/gu) ?? []);

/** The fees named like a standard tariff: "Tarif KN (A)" next to "Tarif KN (N)". Words all fees share do not count. */
function namedLike(fees: Fee[], standard: Tariff[]): Fee[] {
  const names = fees.map((f) => words(f.tariff.tariffName));
  const own = names.map((name) => [...name].filter((word) => !names.every((other) => other.has(word))));
  const scores = own.map((list) => (standard.some((t) => list.every((word) => words(t.tariffName).has(word))) ? list.length : -1));
  const best = Math.max(...scores);
  return best < 0 ? [] : fees.filter((_, i) => scores[i] === best);
}

/** The one fee of several variants a household pays, or undefined when nothing tells. */
function usualVariant(fees: Fee[], standard: Tariff[]): Fee | undefined {
  if (fees.length < 2) return fees[0];
  const groups = new Set(standard.map((t) => t.customerType?.trim()).filter(Boolean));
  const sameGroup = (list: Fee[]) => list.filter((f) => groups.has(f.tariff.customerType?.trim()));
  const named = namedLike(fees, standard);
  return [named, sameGroup(named), sameGroup(fees), fees].find((list) => list.length > 0 && (list.length === 1 || samePrices(list)))?.[0];
}

/** The fees of one location a household pays: one concession fee and one energy fee. undefined when nothing tells. */
function usualFees(fees: Fee[], standard: Tariff[]): Fee[] | undefined {
  // A fee without an alternative is for everyone, unless its name says otherwise.
  const household = fees.length === 1 ? fees.filter((f) => !OTHER_LEVEL.test(f.tariff.tariffName) && !SECOND_METER.test(f.tariff.tariffName + f.entries.map(commentOf).join())) : fees.filter(isForHouseholds);
  const kinds = [...Map.groupBy(household, (f) => ENERGY_FEE.test(f.tariff.tariffName)).values()];
  const chosen = kinds.map((variants) => usualVariant(variants, standard));
  if (!chosen.length || chosen.some((fee) => !fee)) return undefined;
  // Two prices for the same thing in one tariff: nobody knows which applies.
  const unclear = chosen.some((fee) => {
    const distinct = distinctTaxes(fee!.entries);
    return new Set(distinct.map(commentOf)).size < distinct.length;
  });
  return unclear ? undefined : (chosen as Fee[]);
}

/**
 * The regional fee tariffs a household pays, at all locations. A customer adds up those that have an
 * entry for their canton and municipality. A location where the names do not tell has none.
 */
export function usualRegionalFees(fees: Tariff[], standard: Tariff[]): string[] {
  const locations = new Map<string, Map<string, Fee>>();
  for (const tariff of fees) {
    const add = (key: string, tax: RegionalTax) => {
      const location = locations.get(key) ?? new Map<string, Fee>();
      location.set(tariff.id, { tariff, entries: [...(location.get(tariff.id)?.entries ?? []), tax] });
      locations.set(key, location);
    };
    for (const tax of tariff.prices.cantonalTaxes ?? []) add(`canton:${tax.cantonName}`, tax);
    for (const tax of tariff.prices.municipalityTaxes ?? []) add(`municipality:${tax.municipalityNumber}`, tax);
  }
  const usual = new Set<string>();
  const unclear = new Set<string>();
  for (const location of locations.values()) {
    const at = [...location.values()];
    const chosen = usualFees(at, standard);
    if (chosen) for (const fee of chosen) usual.add(fee.tariff.id);
    else for (const fee of at) unclear.add(fee.tariff.id);
  }
  return fees.map((t) => t.id).filter((id) => usual.has(id) && !unclear.has(id));
}


/** A tariff without a voltage level is not tied to one, so it fits any level. */
export function fitsLevel(tariff: Tariff, level: number | undefined): boolean {
  return tariff.customerVoltageLevel === undefined || level === undefined || tariff.customerVoltageLevel === level;
}

/** The tariffs of one type a customer at a voltage level could have. */
export function candidates(tariffs: Tariff[], type: TariffType, level: number | undefined): Tariff[] {
  return tariffs.filter((t) => t.tariffType === type && fitsLevel(t, level));
}

/**
 * Whether a tariff id is one of the given ids, or numbered after one (id-2, id-3, …): assignIds numbers
 * tariffs that differ only in their locations and prices, such as a concession fee per municipality.
 */
export function matchesId(id: string, ids: string[]): boolean {
  return ids.some((given) => id === given || (id.startsWith(`${given}-`) && /^\d+$/.test(id.slice(given.length + 1))));
}

export const STANDARD_PRODUCT = "standard";
const PARTS = ["electricity", "grid", "metering"] as const;

/** The one electricity and the one grid tariff the utility marks as standard, if they fit together. */
function marked(tariffs: Tariff[]): Pick<CuratedProduct, "electricity" | "grid"> {
  const one = (type: TariffType) => {
    const found = tariffs.filter((t) => t.tariffType === type && t.standardBasegroup === true);
    return found.length === 1 ? found[0] : undefined;
  };
  const electricity = one("electricity");
  const grid = one("grid");
  if (!electricity || !grid || !fitsLevel(electricity, grid.customerVoltageLevel)) return {};
  return { electricity: electricity.id, grid: grid.id };
}

/**
 * The products of a year, and the issues of the curation. "standard" comes from standardBasegroup;
 * an entry "standard" in the curation changes it, field by field. The other entries are added as given.
 * Metering and regional fees a product does not name are read from the names of the tariffs.
 */
export function publishedProducts(tariffs: Tariff[], curated: CuratedProduct[] = []): { products: PublishedProduct[]; issues: Issue[] } {
  const byId = new Map(tariffs.map((t) => [t.id, t]));
  const issues: Issue[] = [];
  const entries = curated.some((p) => p.id === STANDARD_PRODUCT) ? curated : [{ id: STANDARD_PRODUCT }, ...curated];
  const products: PublishedProduct[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const error = (code: string, message: string, params?: Issue["params"]) =>
      issues.push({ severity: "error", code, message: `product ${entry.id}: ${message}`, params: { product: entry.id, ...params } });
    if (seen.has(entry.id)) error("product_duplicate", "the id is used twice");
    seen.add(entry.id);
    const given = entry.id === STANDARD_PRODUCT ? { ...marked(tariffs), ...entry } : entry;
    const known = (id: string | undefined, type: TariffType) => {
      if (id === undefined) return undefined;
      const tariff = byId.get(id);
      if (!tariff) error("product_unknown_tariff", `${type} ${id} is not in the yearly file`, { tariff: id });
      else if (tariff.tariffType !== type) error("product_wrong_type", `${id} is a ${tariff.tariffType} tariff, not ${type}`, { tariff: id });
      return tariff?.tariffType === type ? tariff : undefined;
    };
    const electricity = known(given.electricity, "electricity");
    const grid = known(given.grid, "grid");
    if (!electricity && !grid) continue;
    const level = grid?.customerVoltageLevel ?? electricity?.customerVoltageLevel ?? HOUSEHOLD_LEVEL;
    const metering = given.metering !== undefined ? known(given.metering, "metering") : usualMetering(candidates(tariffs, "metering", level));
    const excluded = given.excludeRegionalFees ?? [];
    for (const id of excluded.filter((id) => !tariffs.some((t) => matchesId(t.id, [id])))) {
      error("product_unknown_tariff", `excludeRegionalFees: ${id} is not in the yearly file`, { tariff: id });
    }
    const fees = given.regionalFees !== undefined
      ? given.regionalFees.filter((id) => known(id, "regional_fees"))
      : usualRegionalFees(candidates(tariffs, "regional_fees", level).filter((t) => !matchesId(t.id, excluded)), [grid, electricity].filter((t) => t !== undefined));
    const derived = [
      ...(given.metering === undefined && metering ? ["metering" as const] : []),
      ...(given.regionalFees === undefined && fees.length ? ["regionalFees" as const] : []),
    ];
    products.push({
      id: entry.id,
      name: given.name ?? [electricity, grid].filter((t) => t !== undefined).map((t) => t.tariffName).join(" + "),
      basis: electricity?.standardBasegroup === true && grid?.standardBasegroup === true && electricity.id === given.electricity && grid.id === given.grid
        ? "standardBasegroup" : "curation",
      ...(electricity ? { electricity: electricity.id } : {}),
      ...(grid ? { grid: grid.id } : {}),
      ...(metering ? { metering: metering.id } : {}),
      ...(fees.length ? { regionalFees: fees } : {}),
      ...(derived.length ? { derived } : {}),
      ...(given.selection ? { selection: given.selection } : {}),
      ...(given.sourceUrl ? { sourceUrl: given.sourceUrl } : {}),
      ...(given.note ? { note: given.note } : {}),
    });
  }
  return { products, issues };
}

/**
 * A published product ready for productYear and composeDay: electricity and grid in the total, metering a
 * choice of every metering tariff of the voltage level with the one of the product as the hint, and every
 * regional fee tariff of the level, those of the product as the usual ones.
 */
export function productOf(published: PublishedProduct, tariffs: Tariff[]): Product {
  const byId = new Map(tariffs.map((t) => [t.id, t]));
  const level = byId.get(published.grid ?? "")?.customerVoltageLevel ?? byId.get(published.electricity ?? "")?.customerVoltageLevel;
  const components: Product["components"] = {};
  for (const part of PARTS.slice(0, 2)) {
    const tariff = byId.get(published[part] ?? "");
    if (!tariff) continue;
    const basis: ProductComponent["basis"] = tariff.standardBasegroup === true ? "standardBasegroup"
      : candidates(tariffs, part, level).length === 1 ? "only" : published.sourceUrl ? "curated" : "suggested";
    components[part] = { tariff: tariff.id, basis };
  }
  const metering = candidates(tariffs, "metering", level).map((t) => t.id);
  if (metering.length === 1) components.metering = { tariff: metering[0], basis: "only" };
  if (metering.length > 1) components.metering = { basis: "choice", options: metering, ...(published.metering ? { usual: published.metering } : {}) };
  return {
    id: published.id,
    name: published.name,
    ...(published.id === STANDARD_PRODUCT ? { default: true } : {}),
    ...(published.sourceUrl ? { sourceUrl: published.sourceUrl } : {}),
    ...(published.note ? { note: published.note } : {}),
    ...(published.selection ? { selection: published.selection } : {}),
    components,
    regionalFees: { tariffs: candidates(tariffs, "regional_fees", level).map((t) => t.id), usual: published.regionalFees ?? [] },
  };
}

/** Every product of a yearly file, ready for productYear and composeDay. */
export function supplyProducts(document: Pick<TariffDocument, "products" | "tariffs">): Product[] {
  return (document.products ?? []).map((published) => productOf(published, document.tariffs));
}
