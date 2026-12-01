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
import { feeEntries, implausibleText, isImplausible, statesCap } from "./regional-fees.ts";
import type {
  CantonFees, LocationFees, ComponentPrice, MunicipalityFees, Product, ProductComponents, ProductSlot, ProductTotal, ProductWindow, RegionalFees, Tariff, TimePrice,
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

interface Location {
  /** Each tariff with this one location only, so it is counted for this location alone. */
  tariffs: Tariff[];
  comments: Set<string>;
}

/** The entries of the fee tariffs per location, such as per canton. */
function byLocation<K>(fees: Tariff[], entries: (tariff: Tariff) => { key: K | undefined; prices: Tariff["prices"]; comment: unknown }[]): Map<K, Location> {
  const result = new Map<K, Location>();
  for (const tariff of fees) {
    for (const { key, prices, comment } of entries(tariff)) {
      if (key === undefined) continue;
      const location = result.get(key) ?? { tariffs: [], comments: new Set<string>() };
      location.tariffs.push({ ...tariff, prices });
      if (typeof comment === "string" && comment.trim()) location.comments.add(comment.trim());
      result.set(key, location);
    }
  }
  return result;
}

/**
 * One location: its tariffs, its fees summed over them, and the comments of the utility. An
 * implausible price gets a note of its own, a cap the flag capped.
 */
function locationFees(location: Location, label: string, notes: Set<string>): LocationFees {
  const ids = [...new Set(location.tariffs.map((t) => t.id))].sort(compareText);
  // Different fees, such as a concession and an energy fee, add up. Tariffs of the same name may be variants.
  for (const [name, same] of Map.groupBy(location.tariffs, (t) => t.tariffName)) {
    const sameIds = [...new Set(same.map((t) => t.id))].sort(compareText);
    if (sameIds.length > 1) notes.add(`${label}: ${sameIds.length} tariffs named ${name} are added up (${sameIds.join(", ")}), check that they are not variants`);
  }
  for (const entry of feeEntries(location.tariffs).filter(isImplausible)) {
    notes.add(`${implausibleText(entry)}: check the source before adding it`);
  }
  const comments = [...location.comments].sort(compareText);
  return {
    tariffs: ids,
    ...alone(location.tariffs, notes),
    ...(comments.length ? { comments } : {}),
    ...(comments.some(statesCap) ? { capped: true as const } : {}),
  };
}

/**
 * The fees of each canton and each municipality, from the regional fee tariffs of the product. Each
 * location sums the entries of all these tariffs: a customer adds the entry of the canton and the
 * entry of the municipality, if there is one. The cantonal fees of the tariffs in everywhere apply in
 * the whole supply area: they are summed into everywhere, not listed under their canton.
 */
export function regionalFeesOf(selected: Tariff[], notes: Set<string>, everywhere: string[] = []):
  Pick<RegionalFees, "everywhere" | "cantons" | "municipalities"> {
  const cantonal = (tariff: Tariff) => (tariff.prices.cantonalTaxes ?? []).map((tax) => ({
    key: typeof tax.cantonName === "string" ? tax.cantonName : undefined,
    prices: { cantonalTaxes: [tax] },
    comment: tax.cantonComment,
  }));
  const cantons = byLocation(selected.filter((t) => !everywhere.includes(t.id)), cantonal);
  const whole = byLocation(selected.filter((t) => everywhere.includes(t.id)), (tariff) => cantonal(tariff).map((e) => ({ ...e, key: "everywhere" })))
    .get("everywhere");
  if (whole) {
    const listed = [...new Set(whole.tariffs.flatMap((t) => (t.prices.cantonalTaxes ?? []).map((tax) => String(tax.cantonName ?? ""))))].sort(compareText);
    notes.add(`the cantonal fees of ${[...new Set(whole.tariffs.map((t) => t.id))].sort(compareText).join(", ")} apply in the whole supply area `
      + `(curation), so they are in everywhere and not under ${listed.join(", ")}`);
  }
  const municipalities = byLocation(selected, (tariff) => (tariff.prices.municipalityTaxes ?? []).map((tax) => ({
    key: typeof tax.municipalityNumber === "number" ? tax.municipalityNumber : undefined,
    prices: { municipalityTaxes: [tax] },
    comment: tax.municipalityComment,
  })));
  const names = new Map(selected.flatMap((t) => (t.prices.municipalityTaxes ?? []).map((tax) => [tax.municipalityNumber, tax.municipalityName ?? ""] as const)));
  for (const { id, prices } of selected) {
    // A price outside the cantonal and municipal fees has no location. No source has one so far.
    const other = [prices.base?.price ? "base" : "", prices.energy?.length ? "energy" : "", prices.power?.length ? "power" : ""].filter(Boolean);
    if (other.length) notes.add(`${id}: ${other.join(", ")} of a regional fee tariff left out, only cantonal and municipal fees are listed`);
  }
  const result = {
    ...(whole ? { everywhere: locationFees(whole, "everywhere", notes) } : {}),
    cantons: [...cantons].map(([canton, location]): CantonFees => ({ canton, ...locationFees(location, canton, notes) }))
      .sort((a, b) => compareText(a.canton, b.canton)),
    municipalities: [...municipalities].map(([number, location]): MunicipalityFees => ({
      number,
      name: names.get(number) ?? "",
      ...locationFees(location, `${names.get(number) ?? ""} (${number})`, notes),
    })).sort((a, b) => compareText(a.name, b.name) || a.number - b.number),
  };
  const capped = [result.everywhere, ...result.cantons, ...result.municipalities].filter((e) => e?.capped).length;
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
    if (!spec || !tariff) {
      missing.push(slot);
      continue;
    }
    inTotal.push(tariff);
    const options = (spec.options ?? []).map((id) => byId.get(id)).filter((t): t is Tariff => t !== undefined).map((option) => {
      const { fixed, energy, windows: own } = alone([option], notes);
      return { id: option.id, tariffName: option.tariffName, ...(option.comment ? { comment: option.comment } : {}), fixed, ...(energy ? { energy } : {}), ...(own ? { windows: own } : {}) };
    });
    components[slot] = {
      basis: spec.basis,
      sourceUrl: spec.sourceUrl,
      tariff,
      howToFind: spec.howToFind,
      ...(options.length ? { options } : {}),
    };
  }
  const { total, notes: totalNotes } = productTotal(inTotal);
  totalNotes.forEach((note) => notes.add(note));
  const { tariffs: feeIds, everywhere, sourceUrl, note } = product.regionalFees ?? { tariffs: [] };
  const selected = feeIds.map((id) => byId.get(id)).filter((t): t is Tariff => t !== undefined);
  const regionalFees: RegionalFees = {
    tariffs: selected.map((t) => t.id),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(note ? { note } : {}),
    ...regionalFeesOf(selected, notes, everywhere),
  };
  return { components, missing, regionalFees, total, notes: [...notes].sort(compareText) };
}
