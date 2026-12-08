/**
 * Day prices in version 2 of the SmartGridready template (schemas/smartgridready/), written as
 * version 1, the format of HDN 2025 that this project publishes. No Node APIs.
 *
 *     version 1:  "grid": [{"unit": "CHF_kWh", "value": 0.11}, {"unit": "CHF_m", "value": 3}]
 *     version 2:  "grid": {"tariff_name": ..., "energy": {"unit": "CHF/kWh", "value": 0.083}, "base": {...}}
 *
 * The same names mean different things, so values are not simply copied:
 * - grid includes the national fees in version 1, but not in version 2. Grid and national_fees are
 *   added. Without national_fees, the price per kWh comes from dso (grid + metering + national fees).
 * - dso and integrated include the monthly metering price in version 2. Their base is left out, and
 *   the one of the yearly file applies: otherwise a product would count metering twice.
 * - metering and refund are in the yearly file. dso_complete and integrated_complete include fees
 *   that depend on the location. They are left out.
 */
import type { ComponentPrice } from "./types.ts";

const PARTS = ["energy", "base", "power", "reactive_energy"] as const;
type Part = (typeof PARTS)[number];
type TariffTypeItem = Partial<Record<Part, ComponentPrice | null>>;

const LEFT_OUT = new Set(["metering", "refund", "dso_complete", "integrated_complete"]);
const WITHOUT_BASE: Part[] = ["energy", "power", "reactive_energy"];

const isItem = (value: unknown): value is TariffTypeItem => typeof value === "object" && value !== null && !Array.isArray(value);

/** Version 2 has an object per component, version 1 a list. */
export function isVersion2(interval: Record<string, unknown>): boolean {
  return Object.values(interval).some(isItem);
}

/** The prices of the items, added per unit. CHF/kW/m becomes CHF_kW_m. */
function sum(items: TariffTypeItem[], parts: readonly Part[] = PARTS): ComponentPrice[] {
  const units = new Map<string, number>();
  for (const part of parts) {
    for (const item of items) {
      const price = item[part];
      if (!price) continue;
      const unit = price.unit.replaceAll("/", "_");
      units.set(unit, (units.get(unit) ?? 0) + price.value);
    }
  }
  return [...units].map(([unit, value]) => ({ unit, value: Number(value.toFixed(10)) })); // 0.1 + 0.2 is 0.3
}

/** The components of one interval in version 1. Adds to notes what was changed or left out. */
export function fromVersion2(interval: Record<string, unknown>, notes: Set<string>): Record<string, ComponentPrice[]> {
  notes.add("read format version 2");
  const result: Record<string, ComponentPrice[]> = {};
  const { start_timestamp: _start, end_timestamp: _end, grid, national_fees: national, dso, ...others } = interval;
  if (isItem(grid)) {
    if (isItem(national)) {
      result.grid = sum([grid, national]);
      notes.add("added national_fees to grid");
    } else if (isItem(dso) && dso.energy) {
      result.grid = [...sum([dso], ["energy"]), ...sum([grid], ["base", "power", "reactive_energy"])];
      notes.add("took the price per kWh of grid from dso, which includes the national fees");
    } else {
      result.grid = sum([grid]);
      notes.add("grid has no national_fees next to it: the national fees may be missing");
    }
  } else if (isItem(dso)) {
    result.grid = sum([dso], WITHOUT_BASE);
    notes.add("wrote dso as grid");
    if (dso.base) notes.add("left out the base of dso, which includes metering");
  } else if (isItem(national)) {
    notes.add("left out national_fees, which has no grid next to it");
  }
  for (const [key, value] of Object.entries(others)) {
    if (value === null) continue;
    if (!isItem(value) || LEFT_OUT.has(key)) {
      notes.add(`left out ${key}`);
    } else if (key === "integrated") {
      result.integrated = sum([value], WITHOUT_BASE);
      if (value.base) notes.add("left out the base of integrated, which includes metering");
    } else {
      result[key] = sum([value]);
    }
  }
  return result;
}
