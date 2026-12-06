/**
 * Leaves out tariffs that cannot be published, instead of blocking the whole year. A tariff with an
 * error of its own, such as "#N/A" as municipality number at BKW, is removed from the document and
 * listed in _meta.excluded with the reason. Errors of the document as a whole still block the year,
 * and so does a year in which every tariff has an error. A regional fee tariff that is left out is
 * also removed from the regional fees of the products: its locations lose that fee. A tariff in the
 * total of a product still blocks the year. No Node APIs.
 */
import type { Issue, Tariff, TariffDocument } from "./types.ts";

export interface ExcludedTariff {
  id: string;
  tariffName: string;
  tariffType: string;
  customerType: string;
  customerVoltageLevel?: number;
  /** What is wrong, one entry per error. */
  problems: string[];
  /** The same by code, for a website that translates. path is the field in the tariff, value what the source has. */
  issues: { code: string; path?: string; value?: string; params?: Issue["params"] }[];
}

// Each round can reveal errors that the previous one hid: documentIssues stops at schema errors.
const MAX_ROUNDS = 5;

/** The index of the tariff an error belongs to, or undefined if it belongs to the document. */
function tariffIndex(issue: Issue, tariffs: Tariff[]): number | undefined {
  const fromPath = /^tariffs\/(\d+)(\/|$)/.exec(issue.path ?? "");
  if (fromPath) return Number(fromPath[1]);
  if (issue.tariff === undefined) return undefined;
  const index = tariffs.findIndex((tariff) => tariff.id === issue.tariff);
  return index >= 0 ? index : undefined; // a product id: the document, not a tariff
}

/** The value at a path such as prices/municipalityTaxes/0/municipalityNumber. */
function valueAt(tariff: Tariff, where: string): unknown {
  return where.split("/").reduce<unknown>((node, key) => (node !== null && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined), tariff);
}

/** What is wrong, with the value the source has, such as: municipalityNumber: must be integer, is "#N/A". */
function problem({ code, message, path, params }: Issue, tariff: Tariff): { text: string; issue: ExcludedTariff["issues"][number] } {
  const where = path?.replace(/^tariffs\/\d+\/?/, "");
  if (!where) return { text: `[${code}] ${message}`, issue: { code, ...(params ? { params } : {}) } };
  const found = valueAt(tariff, where);
  const value = found === undefined ? undefined : JSON.stringify(found).slice(0, 80);
  return {
    text: `${where}: ${message}${value === undefined ? "" : `, is ${value}`}`,
    issue: { code, path: where, ...(value === undefined ? {} : { value }) },
  };
}

/**
 * Remove the tariffs with errors of their own. check runs every rule on a document and returns the
 * issues after waivers. Returns the document to publish, the removed tariffs and the remaining issues.
 */
export function excludeBrokenTariffs(document: TariffDocument, check: (document: TariffDocument) => Issue[]):
  { document: TariffDocument; excluded: ExcludedTariff[]; issues: Issue[] } {
  const excluded: ExcludedTariff[] = [];
  let current = document;
  let issues = check(current);
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const broken = new Map<number, ReturnType<typeof problem>[]>();
    for (const issue of issues.filter((i) => i.severity === "error")) {
      const index = tariffIndex(issue, current.tariffs);
      if (index !== undefined) broken.set(index, [...(broken.get(index) ?? []), problem(issue, current.tariffs[index])]);
    }
    if (broken.size === 0 || broken.size === current.tariffs.length) break;
    for (const [index, problems] of broken) {
      const { id, tariffName, tariffType, customerType, customerVoltageLevel } = current.tariffs[index];
      excluded.push({ id, tariffName, tariffType, customerType, ...(customerVoltageLevel === undefined ? {} : { customerVoltageLevel }), problems: problems.map((p) => p.text), issues: problems.map((p) => p.issue) });
    }
    const removed = new Set([...broken.keys()].map((index) => current.tariffs[index].id));
    current = {
      ...current,
      tariffs: current.tariffs.filter((_, index) => !broken.has(index)),
      products: current.products.map((product) => {
        const fees = product.regionalFees;
        if (!fees?.tariffs.some((id) => removed.has(id))) return product;
        const optional = fees.optional?.filter((id) => !removed.has(id));
        const { optional: _old, ...rest } = fees;
        return { ...product, regionalFees: { ...rest, tariffs: fees.tariffs.filter((id) => !removed.has(id)), ...(optional?.length ? { optional } : {}) } };
      }),
    };
    issues = check(current);
  }
  return { document: current, excluded, issues };
}
