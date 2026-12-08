/**
 * The standard product, made from what the utility marks with standardBasegroup, and proposals for
 * other products. suggestProducts proposes which tariffs form a product, because the VSE format has no link between electricity,
 * grid and metering. A person checks each proposal against the price sheet. Regional fees are not
 * proposed: a product lists every regional fee tariff of its voltage level, as published.
 * No Node APIs.
 */
import { usualMetering } from "./metering.ts";
import { candidates, fitsLevel, resolveProducts } from "./product-spec.ts";
import { slugify } from "./json.ts";
import type { CuratedProduct, Tariff, TariffDocument } from "./types.ts";

/** The one electricity and the one grid tariff the utility marks as standard, if they fit together. */
function standardPair(tariffs: Tariff[]): { electricity: Tariff; grid: Tariff } | undefined {
  const marked = (type: string) => tariffs.filter((t) => t.tariffType === type && t.standardBasegroup === true);
  const [electricity, ...moreElectricity] = marked("electricity");
  const [grid, ...moreGrid] = marked("grid");
  if (!electricity || !grid || moreElectricity.length || moreGrid.length) return undefined;
  return fitsLevel(electricity, grid.customerVoltageLevel) ? { electricity, grid } : undefined;
}

/**
 * Adds the standard product of a household if the curation has none: the electricity and grid tariff
 * the utility marks with standardBasegroup. VSE does not say which metering tariff belongs to them, so
 * the only one that fits is in the total, and of several the customer chooses, with a hint which one is
 * usual. Nothing is guessed:
 * without an unambiguous pair there is no standard product.
 */
export function withStandardProduct(document: TariffDocument): TariffDocument {
  const pair = standardPair(document.tariffs);
  if (!pair || document.products.some((p) => p.default || p.id === "standard")) return document;
  const { electricity, grid } = pair;
  const metering = candidates(document.tariffs, "metering", grid.customerVoltageLevel);
  const usual = usualMetering(metering)?.id;
  const { products } = resolveProducts([{
    id: "standard",
    name: `${electricity.tariffName} + ${grid.tariffName}`,
    default: true,
    components: {
      electricity: electricity.id,
      grid: grid.id,
      ...(metering.length === 1 ? { metering: metering[0].id } : {}),
      ...(metering.length > 1 ? { metering: { basis: "choice" as const, options: metering.map((t) => t.id), ...(usual ? { usual } : {}) } } : {}),
    },
  }], document.tariffs);
  return { ...document, products: [...products, ...document.products] };
}

type Component = CuratedProduct["components"]["metering"];

/** The first candidate in the total, the others as options. */
function withOptions(found: Tariff[]): Component {
  if (found.length === 1) return found[0].id;
  return { tariff: found[0].id, options: found.slice(1).map((t) => t.id) };
}

/**
 * Candidates, matched on voltage level, customer group and dynamic or not.
 * Metering: the first tariff that fits, the others as options. The combination of the electricity and grid tariff the utility marks with
 * standardBasegroup (VSE 1.0.1) is proposed as the default product, with the id "standard".
 */
export function suggestProducts(document: TariffDocument): CuratedProduct[] {
  const { tariffs } = document;
  const byId = new Map(tariffs.map((t) => [t.id, t]));
  const products = suggestPairs(tariffs);
  // Only an unambiguous pair is the default: VSE 1.0.1 allows one standard tariff per type.
  const standard = products.filter((p) => byId.get(p.components.electricity as string)?.standardBasegroup === true
    && byId.get(p.components.grid as string)?.standardBasegroup === true);
  if (standard.length === 1) Object.assign(standard[0], { id: "standard", default: true });
  return products;
}

function suggestPairs(tariffs: Tariff[]): CuratedProduct[] {
  return tariffs.filter((t) => t.tariffType === "electricity").flatMap((electricity) => {
    const isDynamic = electricity.tariffForm === "dynamic";
    const grids = tariffs.filter((grid) => grid.tariffType === "grid" && fitsLevel(grid, electricity.customerVoltageLevel)
      && grid.customerType === electricity.customerType && (grid.tariffForm === "dynamic") === isDynamic);
    return grids.map((grid): CuratedProduct => {
      const level = grid.customerVoltageLevel;
      const components: CuratedProduct["components"] = { electricity: electricity.id, grid: grid.id };
      const metering = candidates(tariffs, "metering", level);
      if (metering.length) components.metering = withOptions(metering);
      return {
        id: slugify(`${electricity.tariffName} ${grid.tariffName}`, 80) + (level ? `-ne${level}` : ""),
        name: `${electricity.tariffName} + ${grid.tariffName}`,
        components,
      };
    });
  });
}
