/**
 * Products from curation/<year>.json in their published form: every component with the tariff in
 * the total, where that choice comes from (basis), and the options a customer may have instead.
 * The regional fee tariffs are resolved to ids: their fees depend on the location and are not in
 * the total. No Node APIs.
 */
import type { Basis, CuratedProduct, Issue, Product, ProductComponent, ProductSlot, RegionalFeeSelection, Tariff, TariffType } from "./types.ts";

const STANDARD_TYPES: TariffType[] = ["electricity", "grid"];
const SLOTS: string[] = ["electricity", "grid", "metering"] satisfies ProductSlot[];

/** A tariff without a voltage level is not tied to one, so it fits any level. */
export function fitsLevel(tariff: Tariff, level: number | undefined): boolean {
  return tariff.customerVoltageLevel === undefined || level === undefined || tariff.customerVoltageLevel === level;
}

/** The tariffs a customer of a product could have for one component: same type, same voltage level. */
export function candidates(tariffs: Tariff[], slot: TariffType, level: number | undefined): Tariff[] {
  return tariffs.filter((t) => t.tariffType === slot && fitsLevel(t, level));
}

/** Where a choice comes from, if the curation does not say. */
function derivedBasis(slot: ProductSlot, tariff: Tariff | undefined, tariffs: Tariff[], level: number | undefined, hasSource: boolean): Basis {
  if (tariff && STANDARD_TYPES.includes(slot) && tariff.standardBasegroup === true) return "standardBasegroup";
  if (tariff && candidates(tariffs, slot, level).length === 1) return "only";
  return hasSource ? "curated" : "suggested";
}

/**
 * Resolve the products of a year. Returns the products in published form and the issues of the
 * curation, such as a basis that does not hold.
 */
export function resolveProducts(curated: CuratedProduct[], tariffs: Tariff[]): { products: Product[]; issues: Issue[] } {
  const byId = new Map(tariffs.map((t) => [t.id, t]));
  const issues: Issue[] = [];
  // status was part of a product until 8.0.0 and is ignored.
  const products = curated.map(({ status: _status, ...product }): Product => {
    const error = (code: string, message: string) => issues.push({ severity: "error", code, tariff: product.id, message });
    const gridId = typeof product.components.grid === "string" ? product.components.grid : product.components.grid?.tariff;
    const level = gridId ? byId.get(gridId)?.customerVoltageLevel : undefined;
    const components: Product["components"] = {};
    for (const [slot, value] of Object.entries(product.components) as [ProductSlot, CuratedProduct["components"][ProductSlot]][]) {
      if (!SLOTS.includes(slot)) {
        error("product_unknown_slot", `${slot} is not a component of a product: regional fees are listed in regionalFees`);
        continue;
      }
      const given = typeof value === "string" ? { tariff: value } : { ...value! };
      const tariff = given.tariff ? byId.get(given.tariff) : undefined;
      const basis = given.basis ?? derivedBasis(slot, tariff, tariffs, level, Boolean(given.sourceUrl ?? product.sourceUrl));
      if (basis === "standardBasegroup" && tariff?.standardBasegroup !== true) {
        error("basis_not_standard", `${slot}: ${given.tariff} has no standardBasegroup`);
      }
      if (basis === "only" && candidates(tariffs, slot, level).length !== 1) {
        error("basis_not_only", `${slot}: the yearly file has ${candidates(tariffs, slot, level).length} ${slot} tariffs for this level`);
      }
      if (basis === "curated" && !given.sourceUrl && !product.sourceUrl) {
        error("curated_without_source", `${slot}: a curated choice needs sourceUrl, on the component or the product`);
      }
      if (basis === "choice" ? given.tariff || !given.options?.length : false) {
        error("choice_without_options", `${slot}: basis choice needs options and no tariff`);
      }
      if (!given.tariff && basis !== "choice") error("component_without_tariff", `${slot} needs a tariff`);
      const component: ProductComponent = { ...given, basis };
      components[slot] = component;
    }
    const fees = regionalFees(product.regionalFees, tariffs, level);
    fees.unknown.forEach((message) => error("regional_fees_unknown", message));
    return { ...product, components, regionalFees: fees.selected };
  });
  return { products, issues };
}

/**
 * Whether a tariff id is one of the given ids, or numbered after one (id-2, id-3, …): assignIds numbers
 * tariffs that differ only in their locations and prices, such as a concession fee per municipality.
 */
export function matchesId(id: string, ids: string[]): boolean {
  return ids.some((given) => id === given || (id.startsWith(`${given}-`) && /^\d+$/.test(id.slice(given.length + 1))));
}

/**
 * The regional fee tariffs of a product: every regional fee tariff of its voltage level, as the utility
 * publishes them. The curation only suggests which are optional, and they must be among them. unknown names what the
 * curation has but the year not.
 */
export function regionalFees(selection: RegionalFeeSelection | undefined, tariffs: Tariff[], level: number | undefined):
  { selected: Product["regionalFees"]; unknown: string[] } {
  const fees = candidates(tariffs, "regional_fees", level);
  const { optional = [], sourceUrl, note } = selection ?? {};
  const known = optional.filter((id) => fees.some((t) => matchesId(t.id, [id])));
  return {
    selected: {
      tariffs: fees.map((t) => t.id),
      ...(known.length ? { optional: known } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(note ? { note } : {}),
    },
    unknown: optional.filter((id) => !known.includes(id)).map((id) => `regionalFees.optional: no regional fee tariff ${id} for this voltage level`),
  };
}

/** The tariff ids of a product: the ones in the total, the options and the regional fees. */
export function productTariffIds(product: Product): { slot: TariffType; id: string; option: boolean }[] {
  return [
    ...(Object.entries(product.components) as [ProductSlot, ProductComponent][]).flatMap(([slot, component]) => [
      ...(component.tariff ? [{ slot, id: component.tariff, option: false }] : []),
      ...(component.options ?? []).map((id) => ({ slot, id, option: true })),
    ]),
    // Fees are not in the total, so their voltage level does not count as the level of the product.
    ...(product.regionalFees?.tariffs ?? []).map((id) => ({ slot: "regional_fees" as const, id, option: true })),
  ];
}
