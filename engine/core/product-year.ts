/**
 * One year of a product: every component a customer pays, as the tariffs of the yearly file, and
 * their sum. This is the file to read to know what a household pays. No Node APIs.
 *
 * - total: electricity, grid and metering, the same for every customer of the product.
 * - regionalFees: the fees by canton and by municipality, as the utility reports them. Not in the
 *   total: a customer adds the entry of the canton and of the municipality where they live.
 *
 * - fixed: the monthly prices (CHF_m) of all components and their total.
 * - windows: the prices that depend on the time, per Swiss wall-clock window. The windows of all
 *   components are cut into one set, so each window has one price per component and a total.
 *   Written as in VSE 1.0.1: the day ends at 23:59, a window across midnight is split in two.
 * - dynamic: the components whose price per kWh changes every day. Their day prices are not in the
 *   windows: see the day files of the product.
 */
import { ORDER, yearlyParts, type Parts } from "./compose.ts";
import { compareText } from "./json.ts";
import { MONTHS, WEEKDAYS, windowRanges } from "./rules.ts";
import { matchesId } from "./customer-groups.ts";
import { feeEntries, implausibleText, isImplausible, statesCap } from "./regional-fees.ts";
import type {
  CantonFees, ComponentPrice, FeeEntry, MunicipalityFees, Product, ProductComponents, ProductSlot, ProductTotal, ProductWindow, RegionalFees, Tariff, TimePrice,
} from "./types.ts";

/** The components in the total. Regional fees depend on the location: see regionalFees. */
export const SLOTS: ProductSlot[] = ["electricity", "grid", "metering"];
const MINUTES_PER_DAY = 1440;
const FIXED_UNIT = "CHF_m";

const round = (value: number) => Number(value.toFixed(6));
const rank = (component: string) => (ORDER.includes(component) ? ORDER.indexOf(component) : ORDER.length);

function merge(target: Parts, source: Parts, keep: (unit: string) => boolean): void {
  for (const [component, units] of source) {
    for (const [unit, value] of units) {
      if (!keep(unit)) continue;
      const into = target.get(component) ?? new Map<string, number>();
      into.set(unit, (into.get(unit) ?? 0) + value);
      target.set(component, into);
    }
  }
}

/** Parts as written in a file: each component with its prices, then the total per unit. */
function written(parts: Parts): Record<string, ComponentPrice[]> {
  const result: Record<string, ComponentPrice[]> = {};
  const total = new Map<string, number>();
  for (const component of [...parts.keys()].sort((a, b) => rank(a) - rank(b) || compareText(a, b))) {
    const units = [...parts.get(component)!].sort(([a], [b]) => compareText(a, b));
    if (!units.length) continue;
    result[component] = units.map(([unit, value]) => ({ unit, value: round(value) }));
    for (const [unit, value] of units) total.set(unit, (total.get(unit) ?? 0) + value);
  }
  result.total = [...total].sort(([a], [b]) => compareText(a, b)).map(([unit, value]) => ({ unit, value: round(value) }));
  return result;
}

/** Every time-based price list of a tariff, including the regional fees. */
function timeLists(tariff: Tariff): TimePrice[][] {
  const { prices } = tariff;
  return [
    prices.energy, prices.power,
    ...(prices.municipalityTaxes ?? []).map((tax) => tax.municipalityEnergy),
    ...(prices.cantonalTaxes ?? []).map((tax) => tax.cantonEnergy),
  ].filter((list): list is TimePrice[] => Array.isArray(list));
}

function applies(entry: TimePrice, month: number, weekday: number): boolean {
  return (!entry.months?.length || entry.months.includes(MONTHS[month]))
    && (!entry.weekdays?.length || entry.weekdays.includes(WEEKDAYS[weekday]));
}

interface Segment {
  from: number;
  to: number;
  key: string;
  parts: Parts;
}

const keyOf = (parts: Parts) => JSON.stringify([...parts].sort(([a], [b]) => compareText(a, b))
  .map(([component, units]) => [component, [...units].sort(([a], [b]) => compareText(a, b))]));

/** The segments of one month and weekday with the same prices, from 00:00 to the end of the day. */
function dayProfile(tariffs: Tariff[], month: number, weekday: number, notes: Set<string>): Segment[] {
  const cuts = new Set([0, MINUTES_PER_DAY]);
  for (const tariff of tariffs) {
    for (const list of timeLists(tariff)) {
      for (const entry of list.filter((e) => applies(e, month, weekday))) {
        for (const [from, to] of windowRanges(entry.from, entry.to)) cuts.add(from).add(to);
      }
    }
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  const segments: Segment[] = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const parts: Parts = new Map();
    for (const tariff of tariffs) {
      merge(parts, yearlyParts(tariff, { date: "", month, weekday, minute: sorted[i] }, notes), (unit) => unit !== FIXED_UNIT);
    }
    const key = keyOf(parts);
    const previous = segments.at(-1);
    if (previous && previous.key === key) previous.to = sorted[i + 1];
    else segments.push({ from: sorted[i], to: sorted[i + 1], key, parts });
  }
  return segments;
}

const clock = (minute: number) => (minute >= MINUTES_PER_DAY ? "23:59"
  : `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`);

/**
 * The windows of a year. Months and weekdays with the same prices over the day are grouped, so a
 * tariff with summer and winter prices gives two groups, not 84.
 */
function windows(tariffs: Tariff[], notes: Set<string>): ProductWindow[] {
  const profiles = MONTHS.map((_, month) => WEEKDAYS.map((_, weekday) => dayProfile(tariffs, month, weekday, notes)));
  const profileKey = (segments: Segment[]) => segments.map((s) => `${s.from}-${s.to}:${s.key}`).join("|");
  // Per month: weekdays grouped by their profile. Then months grouped by that grouping.
  const monthGroups = new Map<string, { months: number[]; weekdays: number[][]; profiles: Segment[][] }>();
  profiles.forEach((days, month) => {
    const byProfile = new Map<string, number[]>();
    days.forEach((segments, weekday) => byProfile.set(profileKey(segments), [...(byProfile.get(profileKey(segments)) ?? []), weekday]));
    const signature = JSON.stringify([...byProfile]);
    const group = monthGroups.get(signature) ?? { months: [], weekdays: [...byProfile.values()], profiles: [...byProfile.values()].map((w) => days[w[0]]) };
    group.months.push(month);
    monthGroups.set(signature, group);
  });
  const result: ProductWindow[] = [];
  for (const group of monthGroups.values()) {
    group.weekdays.forEach((weekdays, i) => {
      for (const segment of group.profiles[i]) {
        if (!segment.parts.size) continue;
        result.push({
          months: group.months.map((m) => MONTHS[m]),
          weekdays: weekdays.map((w) => WEEKDAYS[w]),
          from: clock(segment.from),
          to: clock(segment.to),
          ...written(segment.parts),
        });
      }
    });
  }
  return result;
}

/** The total of the tariffs of a product: fixed monthly prices, prices per window, dynamic components. */
export function productTotal(tariffs: Tariff[]): { total: ProductTotal; notes: string[] } {
  const notes = new Set<string>();
  const fixed: Parts = new Map();
  for (const tariff of tariffs) merge(fixed, yearlyParts(tariff, { date: "", month: 0, weekday: 0, minute: 0 }, notes), (unit) => unit === FIXED_UNIT);
  return {
    total: {
      fixed: written(fixed),
      windows: windows(tariffs, notes),
      dynamic: tariffs.filter((t) => t.tariffForm === "dynamic").map((t) => t.tariffType as ProductSlot),
    },
    notes: [...notes].sort(compareText),
  };
}

const ALL_MONTHS = MONTHS.length;
const ALL_WEEKDAYS = WEEKDAYS.length;

/** The total of one tariff or location alone, as short as possible: one price if it applies all the time. */
function alone(tariffs: Tariff[], notes: Set<string>): { fixed: ComponentPrice[]; energy?: ComponentPrice[]; windows?: ProductWindow[] } {
  const { total, notes: own } = productTotal(tariffs);
  own.forEach((note) => notes.add(note));
  const windows = total.windows.map(({ months, weekdays, from, to, total: sum }) => ({ months, weekdays, from, to, total: sum }));
  const fixed = (total.fixed.total ?? []).filter((price) => price.value !== 0);
  const [only] = windows;
  if (windows.length === 1 && only.months.length === ALL_MONTHS && only.weekdays.length === ALL_WEEKDAYS && only.from === "00:00" && only.to === "23:59") {
    return { fixed, energy: only.total as ComponentPrice[] };
  }
  return { fixed, ...(windows.length ? { windows } : {}) };
}

/**
 * The entries of the regional fee tariffs at each location, as published: one entry per tariff and
 * location, nothing summed. Different names are different fees. Entries of the same name at one
 * location are usually variants of one fee, such as a fee up to and above 500 MWh a year: if more
 * than one of them is not optional, a note names them, so a person can name the one a household pays
 * in the customer group.
 */
export function regionalFeesOf(selected: Tariff[], notes: Set<string>, optional: string[] = [], usual?: string[]):
  Pick<RegionalFees, "cantons" | "municipalities"> {
  const entryOf = (tariff: Tariff, prices: Tariff["prices"], comment: unknown): FeeEntry => {
    const text = typeof comment === "string" ? comment.trim() : "";
    const tariffComment = typeof tariff.comment === "string" ? tariff.comment.trim() : "";
    return {
      tariff: tariff.id,
      name: tariff.tariffName,
      ...(tariffComment ? { tariffComment } : {}),
      ...(text ? { comment: text } : {}),
      ...alone([{ ...tariff, prices }], notes),
      ...(statesCap(text) ? { capped: true as const } : {}),
      ...(feeEntries([{ ...tariff, prices }]).some(isImplausible) ? { implausible: true as const } : {}),
      ...((usual ? !usual.includes(tariff.id) : matchesId(tariff.id, optional)) ? { optional: true as const } : {}),
    };
  };
  const cantons = new Map<string, FeeEntry[]>();
  const municipalities = new Map<number, { name: string; entries: FeeEntry[] }>();
  for (const tariff of selected) {
    for (const tax of tariff.prices.cantonalTaxes ?? []) {
      if (typeof tax.cantonName !== "string") continue;
      cantons.set(tax.cantonName, [...(cantons.get(tax.cantonName) ?? []), entryOf(tariff, { cantonalTaxes: [tax] }, tax.cantonComment)]);
    }
    for (const tax of tariff.prices.municipalityTaxes ?? []) {
      if (typeof tax.municipalityNumber !== "number") continue;
      const location = municipalities.get(tax.municipalityNumber) ?? { name: tax.municipalityName ?? "", entries: [] };
      location.entries.push(entryOf(tariff, { municipalityTaxes: [tax] }, tax.municipalityComment));
      municipalities.set(tax.municipalityNumber, location);
    }
    // A price outside the cantonal and municipal fees has no location. No source has one so far.
    const { base, energy, power } = tariff.prices;
    const other = [base?.price ? "base" : "", energy?.length ? "energy" : "", power?.length ? "power" : ""].filter(Boolean);
    if (other.length) notes.add(`${tariff.id}: ${other.join(", ")} of a regional fee tariff left out, only cantonal and municipal fees are listed`);
  }
  // By name, the optional entries after the others, so the usual one comes first.
  const byTariff = (a: FeeEntry, b: FeeEntry) => compareText(a.name, b.name) || Number(a.optional ?? false) - Number(b.optional ?? false) || compareText(a.tariff, b.tariff);
  const check = (label: string, entries: FeeEntry[]) => {
    for (const [name, same] of Map.groupBy(entries.filter((e) => !e.optional), (e) => e.name)) {
      if (new Set(same.map((e) => e.tariff)).size < 2) continue;
      notes.add(`${label}: ${same.length} tariffs named ${name} (${same.map((e) => e.tariff).join(", ")}), usually variants of one fee: `
        + "exclude those a household does not pay with excludeRegionalFees of the customer group");
    }
  };
  for (const entry of feeEntries(selected).filter(isImplausible)) notes.add(`${implausibleText(entry)}: do not add it to a total`);
  const result = {
    cantons: [...cantons].map(([canton, entries]): CantonFees => ({ canton, entries: entries.sort(byTariff) }))
      .sort((a, b) => compareText(a.canton, b.canton)),
    municipalities: [...municipalities].map(([number, { name, entries }]): MunicipalityFees => ({ number, name, entries: entries.sort(byTariff) }))
      .sort((a, b) => compareText(a.name, b.name) || a.number - b.number),
  };
  result.cantons.forEach((c) => check(c.canton, c.entries));
  result.municipalities.forEach((m) => check(`${m.name} (${m.number})`, m.entries));
  const capped = [...result.cantons, ...result.municipalities].filter((l) => l.entries.some((e) => e.capped)).length;
  if (capped) {
    notes.add(`${capped === 1 ? "1 location has" : `${capped} locations have`} a cap in the comments of the utility (capped: true), `
      + "which VSE cannot express: the price per kWh applies only up to the cap");
  }
  return result;
}

export interface ProductYear {
  components: ProductComponents;
  missing: ProductSlot[];
  regionalFees: RegionalFees;
  total: ProductTotal;
  notes: string[];
}

/** A product of a year: its components with options, the total, and the regional fees by location. */
export function productYear(product: Product, tariffs: Tariff[]): ProductYear {
  const byId = new Map(tariffs.map((t) => [t.id, t]));
  const notes = new Set<string>();
  const components: ProductComponents = {};
  const missing: ProductSlot[] = [];
  const inTotal: Tariff[] = [];
  for (const slot of SLOTS) {
    const spec = product.components[slot];
    const tariff = spec?.tariff ? byId.get(spec.tariff) : undefined;
    if (tariff) inTotal.push(tariff);
    else missing.push(slot);
    if (!spec || (!tariff && spec.basis !== "choice")) continue;
    if (!tariff) notes.add(`${slot} is not in the total: several tariffs fit, add the one that applies from components.${slot}.options`);
    const options = (spec.options ?? []).map((id) => byId.get(id)).filter((t): t is Tariff => t !== undefined).map((option) => {
      const { fixed, energy, windows: own } = alone([option], notes);
      return { id: option.id, tariffName: option.tariffName, ...(option.comment ? { comment: option.comment } : {}), fixed, ...(energy ? { energy } : {}), ...(own ? { windows: own } : {}) };
    });
    components[slot] = {
      basis: spec.basis,
      sourceUrl: spec.sourceUrl,
      tariff,
      howToFind: spec.howToFind,
      ...(spec.usual && options.some((o) => o.id === spec.usual) ? { usual: spec.usual } : {}),
      ...(options.length ? { options } : {}),
    };
  }
  const { total, notes: totalNotes } = productTotal(inTotal);
  totalNotes.forEach((note) => notes.add(note));
  const { tariffs: feeIds, usual, optional, sourceUrl, note } = product.regionalFees ?? { tariffs: [] };
  const selected = feeIds.map((id) => byId.get(id)).filter((t): t is Tariff => t !== undefined);
  const regionalFees: RegionalFees = {
    tariffs: selected.map((t) => t.id),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(note ? { note } : {}),
    ...regionalFeesOf(selected, notes, optional, usual),
  };
  return { components, missing, regionalFees, total, notes: [...notes].sort(compareText) };
}
