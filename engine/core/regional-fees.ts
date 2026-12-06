/**
 * Checks of the cantonal and municipal fees in regional_fees tariffs. VSE gives them a price per kWh
 * and per month, but sources put more into them: a cap per year in the comment, or a value that
 * cannot be a price per kWh. No Node APIs.
 */
import type { Issue, RegionalTax, Tariff } from "./types.ts";

/** Cantonal and municipal fees in Switzerland are 0 to about 0.08 CHF/kWh. Above this, warn. */
export const MAX_FEE_PER_KWH = 0.1;
const CAP = /deckel|plafond|plafonn|obergrenze|höchstens|maximal|\bmax\.?\s|\bmaximum\b|\bcap(ped)?\b/i;

// An export without a value after the colon: "Plafond en CHF/an: None" and ": -" at BKW.
const NO_VALUE = /:\s*(none|null|nan|n\/a|#n\/a|[-–])?\s*$/i;

/** Whether a comment of the utility states a cap, such as "Deckelung in CHF/a // Plafond en CHF/an: 24". */
export function statesCap(comment: unknown): boolean {
  return typeof comment === "string" && CAP.test(comment) && !NO_VALUE.test(comment);
}

export interface TaxEntry {
  tariff: Tariff;
  kind: "canton" | "municipality";
  tax: RegionalTax;
  /** Such as "Adelboden (15137)" or "ZH". */
  label: string;
  comment?: string;
  /** The highest price per kWh of the entry, if it has one. */
  perKwh?: number;
}

/** Every cantonal and municipal entry of the regional fee tariffs. */
export function feeEntries(tariffs: Tariff[]): TaxEntry[] {
  return tariffs.filter((t) => t.tariffType === "regional_fees").flatMap((tariff) => [
    ...(tariff.prices.cantonalTaxes ?? []).map((tax): TaxEntry => entry(tariff, "canton", tax, String(tax.cantonName ?? ""), tax.cantonComment, tax.cantonEnergy)),
    ...(tariff.prices.municipalityTaxes ?? []).map((tax): TaxEntry =>
      entry(tariff, "municipality", tax, `${tax.municipalityName ?? ""} (${tax.municipalityNumber})`, tax.municipalityComment, tax.municipalityEnergy)),
  ]);
}

function entry(tariff: Tariff, kind: TaxEntry["kind"], tax: RegionalTax, label: string, comment: unknown, energy: RegionalTax["cantonEnergy"]): TaxEntry {
  const prices = (energy ?? []).filter((p) => p.priceUnit === "CHF/kWh").map((p) => p.price);
  return {
    tariff, kind, tax, label,
    ...(typeof comment === "string" && comment.trim() ? { comment: comment.trim() } : {}),
    ...(prices.length ? { perKwh: Math.max(...prices) } : {}),
  };
}

export function isImplausible(entry: TaxEntry): boolean {
  return entry.perKwh !== undefined && entry.perKwh > MAX_FEE_PER_KWH;
}

/** What an implausible fee looks like in a message. */
export function implausibleText(entry: TaxEntry): string {
  return `${entry.label}: ${entry.perKwh} CHF/kWh, regional fees are 0 to about 0.08 CHF/kWh${entry.comment ? ` (comment: ${entry.comment})` : ""}`;
}

const examples = (items: string[]) => {
  const unique = [...new Set(items)];
  return unique.slice(0, 3).join("; ") + (unique.length > 3 ? `; and ${unique.length - 3} more` : "");
};

/**
 * Fees a customer cannot tell apart: the same location, voltage level, name, customer group and
 * comments. With the same price the entry is a duplicate, with another price nobody knows which applies.
 */
function repeatedFees(entries: TaxEntry[]): Issue[] {
  const groups = Map.groupBy(entries, ({ tariff: t, kind, label, comment }) =>
    JSON.stringify([kind, label, t.customerVoltageLevel, t.tariffName, t.customerType, t.startDate, t.comment?.trim() || undefined, comment]));
  return [...groups.values()].filter((same) => same.length > 1).map((same): Issue => {
    const { tariff, label, tax } = same[0];
    const pricesOf = (t: RegionalTax) => JSON.stringify([t.cantonBase, t.cantonEnergy, t.municipalityBase, t.municipalityEnergy]);
    const duplicate = same.every((e) => pricesOf(e.tax) === pricesOf(tax));
    const level = tariff.customerVoltageLevel === undefined ? "" : ` at level ${tariff.customerVoltageLevel}`;
    return {
      severity: "warning", code: duplicate ? "duplicate_regional_fee" : "ambiguous_regional_fee", tariff: tariff.id,
      params: { place: label, count: same.length },
      message: `${label}: ${same.length} entries of ${tariff.tariffName}${level} ${duplicate ? "are the same" : "differ only in the price: which one applies?"}`,
    };
  });
}

/**
 * Warnings on the regional fees of a yearly file. An implausible price per tariff, so the utility
 * finds it, and fees a customer cannot tell apart. Caps once per year, with examples, because a large utility has hundreds of them.
 */
export function regionalFeeIssues(tariffs: Tariff[]): Issue[] {
  const entries = feeEntries(tariffs);
  const issues: Issue[] = entries.filter(isImplausible).map((e) => ({
    severity: "warning", code: "implausible_regional_fee", tariff: e.tariff.id,
    params: { place: e.label, price: e.perKwh! },
    message: `${implausibleText(e)}: check the source, a customer would pay this on top of the total`,
  }));
  issues.push(...repeatedFees(entries));
  const capped = entries.filter((e) => statesCap(e.comment));
  if (capped.length) {
    issues.push({
      severity: "warning", code: "capped_regional_fee",
      message: `${capped.length === 1 ? "1 cantonal or municipal fee states" : `${capped.length} cantonal or municipal fees state`} a cap in their comment, which VSE cannot express, `
        + `so the price per kWh applies only up to it: ${examples(capped.map((e) => `${e.label} "${e.comment}"`))}`,
    });
  }
  return issues;
}
