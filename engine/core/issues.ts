/**
 * Who has to act on an issue. A website shows a utility only what the utility can fix, in the language
 * of the visitor: it translates by code and params, the message is the English fallback. No Node APIs.
 */
import type { Issue, IssueOwner, Tariff } from "./types.ts";

/**
 * - utility: wrong or missing in the file of the utility
 * - none: nothing to fix, such as a cap that VSE cannot express
 * Every other code is about this project: its curation, configuration or files.
 */
const OWNERS: Record<string, IssueOwner> = {
  schema: "utility",
  missing_voltage_level: "utility",
  standard_not_applicable: "utility",
  no_standard_tariff: "utility",
  several_standard_tariffs: "utility",
  standard_tariffs_do_not_fit: "utility",
  unexpected_unit: "utility",
  implausible_energy_price: "utility",
  constant_with_several_prices: "utility",
  constant_with_time_window: "utility",
  dynamic_with_energy_prices: "utility",
  energy_time_gap: "utility",
  energy_time_overlap: "utility",
  start_after_end: "utility",
  wrong_year: "utility",
  implausible_end_date: "utility",
  implausible_regional_fee: "utility",
  duplicate_regional_fee: "utility",
  ambiguous_regional_fee: "utility",
  multilevel_with_single_price: "none",
  indistinguishable_tariffs: "none",
  capped_regional_fee: "none",
  no_default_product: "none", // the reason has an issue of its own, such as no_standard_tariff
};

export function issueOwner(code: string): IssueOwner {
  return OWNERS[code] ?? "project";
}

/** The issues as written to checks.json: with their owner and the name of the tariff. */
export function withOwner(issues: Issue[], tariffs: Tariff[]): Issue[] {
  const names = new Map(tariffs.map((t) => [t.id, t.tariffName]));
  return issues.map((issue) => {
    const tariffName = issue.tariff === undefined ? undefined : names.get(issue.tariff);
    return { ...issue, owner: issueOwner(issue.code), ...(tariffName === undefined ? {} : { tariffName }) };
  });
}
