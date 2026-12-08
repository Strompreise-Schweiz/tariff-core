/**
 * Which of several metering tariffs a household usually has: direct metering in low voltage. VSE has no
 * field for it, so it is read from the names. A hint only (usual), never part of a total. No Node APIs.
 */
import type { Tariff } from "./types.ts";

/** Not low voltage, or no meter of its own. */
const OTHER_LEVEL = /\bNE[ -]?[1-6]\b|netzebene ?[1-6]\b|mittelsp|hochsp|\b(MS|HS|MT|VM)\b|moyenne tension|media tensione|\d ?kV\b|virtu/i;
/** Metering with a current transformer, for large connections; not "ohne Wandlermessung". */
const TRANSFORMER = /(?<!ohne )wandler|indire[ck]?t|(?<!sans mesure par )transfo|\bWM\d?\b/i;
const DIRECT = /(?<!in)dire[kc]t|(?<!in)dirett|ohne wandler|sans mesure par transfo|\bDM\d?\b/i;
/** Among tariffs that cost the same: not the one for a building site or for large customers. */
const NOT_HOUSEHOLD = /baustrom|bauanschl|tempor|provvisor|provisoire|chantier|>|élevée|grande/i;

const textOf = (t: Tariff) => [t.tariffName, t.customerType, t.comment].filter(Boolean).join(" ");
const samePrices = (tariffs: Tariff[]) => new Set(tariffs.map((t) => JSON.stringify(t.prices))).size === 1;

/**
 * The metering tariff a household usually has, or undefined when the names do not tell. The name counts
 * first, then also customer group and comment. Several direct tariffs, such as one per product, must
 * cost the same. If all tariffs cost the same, any is right.
 */
export function usualMetering(tariffs: Tariff[]): Tariff | undefined {
  const low = (text: (t: Tariff) => string) => tariffs.filter((t) => !OTHER_LEVEL.test(text(t)) && !TRANSFORMER.test(text(t)));
  const direct = (text: (t: Tariff) => string) => low(text).filter((t) => DIRECT.test(text(t)));
  const fitting = [direct((t) => t.tariffName), direct(textOf), samePrices(tariffs) ? low(textOf) : [], tariffs].find(samePrices) ?? [];
  return fitting.find((t) => !NOT_HOUSEHOLD.test(textOf(t))) ?? fitting[0];
}
