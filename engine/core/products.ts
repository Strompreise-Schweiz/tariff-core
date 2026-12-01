/**
 * Proposes which tariffs form a product, because the VSE format has no link between electricity,
 * grid and metering. A person checks each proposal against the price sheet. Regional fees are not
 * proposed: without regionalFees a product lists every regional fee tariff of its voltage level.
 * No Node APIs.
 */
import { candidates, fitsLevel } from "./product-spec.ts";
import { slugify } from "./json.ts";
import type { CuratedProduct, Tariff, TariffDocument } from "./types.ts";

type Component = CuratedProduct["components"]["metering"];

/** The first candidate in the total, the others as options. */
function withOptions(found: Tariff[]): Component {
  if (found.length === 1) return found[0].id;
  return { tariff: found[0].id, options: found.slice(1).map((t) => t.id) };
}

/**
 * Candidates with status "suggested", matched on voltage level, customer group and dynamic or not.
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
        status: "suggested",
        components,
      };
    });
  });
}
