/**
 * basicSupply of a yearly file: which tariffs a household in the basic supply has. Only ids, nothing is
 * summed. Electricity and grid are what the utility marks with standardBasegroup. VSE has no field for
 * the metering tariff and the regional fees, so those are read from the names (from: project). What the
 * names do not tell is left out. No Node APIs.
 */
import { compareText } from "./json.ts";
import { usualMetering } from "./metering.ts";
import { withStandardProduct } from "./products.ts";
import { candidates, fitsLevel, matchesId, resolveProducts } from "./product-spec.ts";
import type { BasicSupply, Product, RegionalTax, Tariff, TariffDocument } from "./types.ts";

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

/** basicSupply of a yearly file. curated is the default product of the curation, if it has one. */
export function basicSupply(tariffs: Tariff[], curated?: Product): BasicSupply | undefined {
  const byId = new Map(tariffs.map((t) => [t.id, t]));
  const marked = (type: "electricity" | "grid") => {
    const id = curated?.components[type]?.tariff;
    const found = id ? [byId.get(id)].filter((t) => t !== undefined) : tariffs.filter((t) => t.tariffType === type && t.standardBasegroup === true);
    return found.length === 1 ? found[0] : undefined;
  };
  const electricity = marked("electricity");
  const grid = marked("grid");
  const standard = [grid, electricity].filter((t) => t !== undefined);
  const level = grid?.customerVoltageLevel ?? electricity?.customerVoltageLevel ?? HOUSEHOLD_LEVEL;
  const choices = candidates(tariffs, "metering", level);
  const metering = byId.get(curated?.components.metering?.tariff ?? "") ?? (choices.length ? usualMetering(choices) : undefined);
  const optional = curated?.regionalFees.optional ?? [];
  const fees = usualRegionalFees(candidates(tariffs, "regional_fees", level).filter((t) => !matchesId(t.id, optional)), standard);
  const from = (tariff: Tariff) => (tariff.standardBasegroup === true ? "utility" as const : "project" as const);
  const supply: BasicSupply = {
    ...(electricity ? { electricity: { tariff: electricity.id, from: from(electricity) } } : {}),
    ...(grid ? { grid: { tariff: grid.id, from: from(grid) } } : {}),
    ...(metering ? { metering: { tariff: metering.id, from: "project" } } : {}),
    ...(fees.length ? { regionalFees: { tariffs: fees, from: "project" } } : {}),
  };
  if (!Object.keys(supply).length) return undefined;
  return { ...(curated && electricity && grid ? { name: curated.name } : {}), ...supply };
}

/** A product with the regional fees a household pays. */
function withUsualFees(product: Product, tariffs: Tariff[]): Product {
  const byId = new Map(tariffs.map((t) => [t.id, t]));
  const of = (id: string | undefined) => [byId.get(id ?? "")].filter((t) => t !== undefined);
  const { tariffs: ids, optional = [] } = product.regionalFees;
  if (!ids.length) return product;
  const fees = ids.flatMap(of).filter((t) => !matchesId(t.id, optional));
  const usual = usualRegionalFees(fees, [...of(product.components.grid?.tariff), ...of(product.components.electricity?.tariff)]);
  return { ...product, regionalFees: { ...product.regionalFees, usual } };
}

/** The document with basicSupply and the standard product, and with the usual fees of each product. */
export function withBasicSupply(document: TariffDocument): TariffDocument {
  const supply = basicSupply(document.tariffs, document.products.find((p) => p.default));
  const { tariffs, products, ...rest } = withStandardProduct(document);
  return { ...rest, ...(supply ? { basicSupply: supply } : {}), tariffs, products: products.map((p) => withUsualFees(p, tariffs)) };
}

/**
 * What a website shows of a yearly file, ready for productYear: the basic supply as the product
 * "standard", then the other products, such as dynamic ones. Metering is always a choice, with the usual
 * tariff as a hint. Without a standard electricity and grid tariff there is no product "standard".
 */
export function supplyProducts(document: Pick<TariffDocument, "basicSupply" | "tariffs" | "products">): Product[] {
  const { basicSupply: supply, tariffs } = document;
  const others = (document.products ?? []).filter((p) => !p.default);
  const byId = new Map(tariffs.map((t) => [t.id, t]));
  const electricity = byId.get(supply?.electricity?.tariff ?? "");
  const grid = byId.get(supply?.grid?.tariff ?? "");
  if (!electricity || !grid || !fitsLevel(electricity, grid.customerVoltageLevel)) return others;
  const metering = candidates(tariffs, "metering", grid.customerVoltageLevel).map((t) => t.id);
  const usual = supply?.metering?.tariff;
  const { products: [standard] } = resolveProducts([{
    id: "standard",
    name: supply?.name ?? `${electricity.tariffName} + ${grid.tariffName}`,
    default: true,
    components: {
      electricity: electricity.id,
      grid: grid.id,
      ...(metering.length === 1 ? { metering: metering[0] } : {}),
      ...(metering.length > 1 ? { metering: { basis: "choice" as const, options: metering, ...(usual ? { usual } : {}) } } : {}),
    },
  }], tariffs);
  return [{ ...standard, regionalFees: { ...standard.regionalFees, usual: supply?.regionalFees?.tariffs ?? [] } }, ...others];
}
