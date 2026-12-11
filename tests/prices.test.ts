import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { checkDay, readResponse, splitByDay, toQuarterHours, type ApiResponse } from "../engine/core/price-day.ts";
import { productTotal, productYear, regionalFeesOf } from "../engine/core/product-year.ts";
import { regionalFeeIssues, statesCap } from "../engine/core/regional-fees.ts";
import { publicationSummary, publishedDay } from "../engine/core/publications.ts";
import { priceDayIssues, schemaIssues } from "../engine/core/rules.ts";
import { dayBounds, formatTimestamp, formatUtcZ, inUtc, inZurich, parseTimestamp } from "../engine/core/time.ts";
import type { PriceDay, Tariff, TariffDocument } from "../engine/core/types.ts";
import { matchesId, supplyProducts } from "../engine/core/customer-groups.ts";
import { composeDay } from "../engine/core/compose.ts";
import { build } from "../engine/build.ts";
import { main as fetchMain } from "../engine/fetch.ts";
import { http, HttpError } from "../engine/lib/http.ts";
import { ekzLike, price, readJsonFile, setNow, tempDir, writeJsonFile, type Obj } from "./helpers.ts";

const read = (raw: Obj, source: Obj = {}) => readResponse(raw as ApiResponse, source);

interface DayOptions {
  utcStamps?: boolean;
  dropLast?: number;
  grid?: number;
  minutes?: number;
  withoutKwh?: boolean;
}

function makeDay(day: string, { utcStamps = false, dropLast = 0, grid = 0.11, minutes = 15, withoutKwh = false }: DayOptions = {}): Obj {
  const [start, end] = dayBounds(day);
  const stamp = (ms: number) => (utcStamps ? formatUtcZ(ms) : formatTimestamp(inZurich(ms)));
  const prices: Obj[] = [];
  for (let moment = start.ms; moment < end.ms; moment += minutes * 60_000) {
    const values = withoutKwh ? [{ unit: "CHF_m", value: 5.0 }] : [{ unit: "CHF_kWh", value: grid }, { unit: "CHF_m", value: 5.0 }];
    prices.push({ start_timestamp: stamp(moment), end_timestamp: stamp(moment + minutes * 60_000), grid: values });
  }
  return { publication_timestamp: `${day}T10:00:00Z`, prices: prices.slice(0, prices.length - dropLast) };
}

const SOURCE_URL = "https://api.example.ch/v1/tariffs?tariff_name=grid_d";

function orgRepo(): string {
  const root = tempDir();
  writeJsonFile(path.join(root, "config/source.json"), {
    slug: "muster", name: "Muster AG", vse_id: "CH10000000001", website: "https://example.ch",
    tariffs: [], prices: [{ id: "grid-d", name: "Dyn", url: SOURCE_URL }],
  });
  return root;
}

/** Serve days by the start_timestamp in the request. */
function serve(responses: Record<string, Obj>): void {
  http.fetchBytes = async (url: string) => {
    for (const [day, payload] of Object.entries(responses)) {
      if (url.includes(formatUtcZ(dayBounds(day)[0].ms).replaceAll(":", "%3A"))) return Buffer.from(JSON.stringify(payload));
    }
    return Buffer.from(JSON.stringify({ publication_timestamp: null, prices: [] }));
  };
}

const fetchPrices = (root: string) => fetchMain(["--prices"], root);
const stored = (root: string, day: string) => path.join(root, "data/sources/days/grid-d", day.slice(0, 4), `${day}.json`);
// The dynamic grid tariff of the yearly file of productRepo uses the price source grid-d.
const GRID = "grid-netz-400d-ne7";
const published = (root: string, day: string) => path.join(root, "data/tariffs", day.slice(0, 4), GRID, `${day}.json`);

// ---------------------------------------------------------------------------------------------
// Reading and checking a day

for (const [day, hours, count] of [["2026-03-29", 23, 92], ["2026-07-01", 24, 96], ["2026-10-25", 25, 100]] as const) {
  test(`day length follows the clock change on ${day}`, () => {
    const { prices } = read(makeDay(day));
    const check = checkDay(day, prices);
    assert.ok(check.complete, check.issues.join("; "));
    assert.deepEqual([check.day_length_hours, check.interval_count], [hours, count]);
  });
}

test("Swiss time conversions around the clock changes", () => {
  const zurich = (value: string) => formatTimestamp(inZurich(parseTimestamp(value).ms));
  assert.equal(formatTimestamp(dayBounds("2026-03-29")[1]), "2026-03-30T00:00:00+02:00");
  assert.equal(zurich("2026-03-29T00:59:00Z"), "2026-03-29T01:59:00+01:00");
  assert.equal(zurich("2026-03-29T01:00:00Z"), "2026-03-29T03:00:00+02:00");
  // The hour from 02:00 to 03:00 exists twice on 2026-10-25.
  assert.equal(zurich("2026-10-25T00:30:00Z"), "2026-10-25T02:30:00+02:00");
  assert.equal(zurich("2026-10-25T01:30:00Z"), "2026-10-25T02:30:00+01:00");
  assert.equal(formatTimestamp(inUtc(parseTimestamp("2026-07-02T00:00:00+02:00").ms)), "2026-07-01T22:00:00+00:00");
  assert.equal(formatTimestamp(parseTimestamp("2026-07-02T00:00:00.5+0200")), "2026-07-02T00:00:00+02:00");
  assert.throws(() => parseTimestamp("2026-02-30T00:00:00Z"), /invalid timestamp/);
});

test("the real bug of 96 intervals on a 25 hour day is flagged", () => {
  // EKZ and BKW both delivered 96 intervals for 2026-10-25, ending one hour early.
  const { prices } = read(makeDay("2026-10-25", { dropLast: 4 }));
  const check = checkDay("2026-10-25", prices);
  assert.ok(!check.complete);
  assert.ok(check.issues[0].includes("ends at 2026-10-25T23:00:00+01:00"));
});

test("a day with only the monthly base is not complete", () => {
  // EKZ answered for 2026-11-14 with 96 intervals that had only CHF_m, before publishing the day.
  const { prices } = read(makeDay("2026-11-14", { withoutKwh: true }));
  const check = checkDay("2026-11-14", prices);
  assert.ok(!check.complete);
  assert.deepEqual(check.issues, ["96 of 96 intervals have no price per kWh"]);
});

test("a UTC source lands on the Swiss day", () => {
  const { prices } = read(makeDay("2026-07-02", { utcStamps: true }));
  assert.deepEqual([...splitByDay(prices).keys()], ["2026-07-02"]);
  assert.equal(prices[0].start_timestamp, "2026-07-02T00:00:00+02:00");
});

test("a naive timestamp is rejected", () => {
  assert.throws(() => parseTimestamp("2026-10-25T02:30:00"), /without UTC offset/);
});

test("a component and a unit are renamed and logged", () => {
  const raw = makeDay("2026-07-02");
  for (const entry of raw.prices) {
    entry.dso = entry.grid.map((value: Obj) => ({ ...value, unit: value.unit === "CHF_kWh" ? "CHF/kWh" : value.unit }));
    delete entry.grid;
  }
  const { prices, notes } = read(raw);
  assert.deepEqual(prices[0].grid, [{ unit: "CHF_kWh", value: 0.11 }, { unit: "CHF_m", value: 5 }]);
  assert.deepEqual(notes, ["renamed component dso to grid", "wrote unit CHF/kWh as CHF_kWh"]);
});

test("hourly values become four quarter hours", () => {
  const { prices } = read(makeDay("2026-10-25", { minutes: 60 }));
  const quarters = toQuarterHours(prices);
  assert.equal(quarters.length, 100);
  assert.ok(checkDay("2026-10-25", quarters).complete);
  assert.deepEqual(quarters.slice(0, 4).map((q) => q.grid), Array(4).fill(prices[0].grid));
});

// ---------------------------------------------------------------------------------------------
// Fetching

test("a fetch stores the responses unchanged, and the build publishes them under the tariff", async () => {
  const root = productRepo();
  setNow("2026-07-01T17:00:00Z");
  const day = makeDay("2026-07-02");
  serve({ "2026-07-01": makeDay("2026-07-01"), "2026-07-02": day });
  assert.equal(await fetchPrices(root), 0);
  assert.equal(readFileSync(stored(root, "2026-07-02"), "utf8").trim(), JSON.stringify(day));
  assert.ok(!existsSync(path.join(root, "data/tariffs")), "fetch writes only data/sources");
  assert.equal(build(root), 0);
  const latest = readJsonFile(path.join(root, `data/tariffs/current/${GRID}.json`));
  assert.equal(latest.prices.length, 192);
  assert.equal(latest._meta.valid_to, "2026-07-03T00:00:00+02:00");
  assert.deepEqual(priceDayIssues("latest.json", latest as PriceDay), []);
  const doc = readJsonFile(published(root, "2026-07-02"));
  assert.deepEqual(priceDayIssues("2026-07-02.json", doc as PriceDay), []);
  assert.equal(doc._meta.source.file, "sources/days/grid-d/2026/2026-07-02.json");
  assert.equal(doc._meta.tariff, GRID);
  assert.equal(doc._meta.tariffs, "tariffs/2026.json");
});

test("a late run after midnight loses no day", async () => {
  // Real archive: a run delayed past midnight lost the day before. Backfill recovers it.
  const root = orgRepo();
  serve(Object.fromEntries(["2026-07-01", "2026-07-02", "2026-07-03"].map((d) => [d, makeDay(d)])));
  setNow("2026-07-01T17:00:00Z");
  await fetchPrices(root);
  setNow("2026-07-02T23:30:00Z"); // 01:30 on 3 July in Zurich
  assert.equal(await fetchPrices(root), 0);
  assert.ok(existsSync(stored(root, "2026-07-03")));
  assert.ok(existsSync(stored(root, "2026-07-02")));
});

function snapshot(root: string): Map<string, Buffer> {
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".json"))
    .map((e) => path.join(e.parentPath, e.name));
  return new Map(files.sort().map((file) => [file, readFileSync(file)]));
}

test("a repeated fetch and build changes nothing", async () => {
  const root = orgRepo();
  setNow("2026-07-01T17:00:00Z");
  serve({ "2026-07-01": makeDay("2026-07-01"), "2026-07-02": makeDay("2026-07-02") });
  await fetchPrices(root);
  build(root);
  const before = snapshot(root);
  setNow("2026-07-01T19:00:00Z");
  await fetchPrices(root);
  build(root);
  assert.deepEqual(snapshot(root), before);
});

test("a correction overwrites, a partial response does not", async () => {
  const root = orgRepo();
  setNow("2026-07-01T17:00:00Z");
  serve({ "2026-07-02": makeDay("2026-07-02") });
  await fetchPrices(root);
  serve({ "2026-07-02": makeDay("2026-07-02", { dropLast: 8 }) });
  await fetchPrices(root);
  assert.equal(readJsonFile(stored(root, "2026-07-02")).prices.length, 96);
  serve({ "2026-07-02": makeDay("2026-07-02", { grid: 0.2 }) });
  await fetchPrices(root);
  assert.equal(readJsonFile(stored(root, "2026-07-02")).prices[0].grid[0].value, 0.2);
});

test("a missing or incomplete tomorrow fails only after the alert hour", async () => {
  const root = orgRepo();
  serve({ "2026-07-01": makeDay("2026-07-01"), "2026-07-02": makeDay("2026-07-02", { withoutKwh: true }) });
  setNow("2026-07-01T17:00:00Z"); // 19:00
  assert.equal(await fetchPrices(root), 0);
  setNow("2026-07-01T20:00:00Z"); // 22:00
  assert.equal(await fetchPrices(root), 1);
});

test("a source without window support gets a plain request", async () => {
  const root = orgRepo();
  const calls: string[] = [];
  http.fetchBytes = async (url: string) => {
    calls.push(url);
    if (url.includes("start_timestamp")) throw new HttpError(url, 400, "Bad Request");
    return Buffer.from(JSON.stringify(makeDay("2026-07-02", { utcStamps: true })));
  };
  setNow("2026-07-01T17:00:00Z");
  await fetchPrices(root);
  assert.ok(existsSync(stored(root, "2026-07-02")));
  assert.ok(calls.some((c) => c.includes("tariff_name=grid_d") && !c.includes("start_timestamp")));
});

test("a source starts on its first day and stops after its last", async () => {
  const root = orgRepo();
  const config = readJsonFile(path.join(root, "config/source.json"));
  Object.assign(config.prices[0], { valid_from: "2027-01-01", valid_to: "2027-12-31" });
  writeJsonFile(path.join(root, "config/source.json"), config);
  serve({ "2027-01-01": makeDay("2027-01-01") });
  setNow("2026-12-30T20:00:00Z");
  assert.equal(await fetchPrices(root), 0);
  assert.ok(!existsSync(path.join(root, "data/sources/days/grid-d")));
  setNow("2026-12-31T20:30:00Z");
  assert.equal(await fetchPrices(root), 0);
  assert.ok(existsSync(stored(root, "2027-01-01")));
  assert.ok(!existsSync(path.join(root, "data/sources/days/grid-d/2026")));
  setNow("2028-01-02T20:30:00Z");
  assert.equal(await fetchPrices(root), 0);
});

// ---------------------------------------------------------------------------------------------
// Building: corrections and products

test("a correction from curation replaces a component and is recorded", () => {
  const root = productRepo();
  setNow("2026-07-02T10:00:00Z");
  writeJsonFile(stored(root, "2026-07-02"), makeDay("2026-07-02"));
  writeJsonFile(path.join(root, "curation/2026.json"), {
    year: 2026,
    prices: [{ prices: "grid-d", from: "2026-07-01", set: { metering: [{ unit: "CHF_m", value: 6.9 }] }, reason: "Metering from the price sheet" }],
  });
  assert.equal(build(root), 0);
  const doc = readJsonFile(published(root, "2026-07-02"));
  assert.deepEqual(doc.prices[0].metering, [{ unit: "CHF_m", value: 6.9 }]);
  assert.deepEqual(doc._meta.corrections, [{ set: ["metering"], reason: "Metering from the price sheet" }]);
  // The stored response stays as the utility sent it.
  assert.ok(!("metering" in readJsonFile(stored(root, "2026-07-02")).prices[0]));
});

test("a correction for an unknown price source blocks the year", () => {
  const root = productRepo();
  writeJsonFile(path.join(root, "curation/2026.json"), {
    year: 2026, prices: [{ prices: "nope", set: { grid: [] }, reason: "x" }],
  });
  assert.ok(build(root) > 0);
  const year = readJsonFile(path.join(root, "data/checks.json")).tariffs[0];
  assert.equal(year.published, false);
  assert.ok(year.issues.some((i: Obj) => i.code === "curation_unknown_prices"));
});

/** A utility with a yearly file whose dynamic grid tariff uses the price source grid-d. */
function productRepo(): string {
  const root = orgRepo();
  const config = readJsonFile(path.join(root, "config/source.json"));
  config.tariffs = [{ name: "muster", file: "curation/2026.source.json" }];
  writeJsonFile(path.join(root, "config/source.json"), config);
  writeJsonFile(path.join(root, "curation/2026.source.json"), ekzLike());
  return root;
}

/** What a consumer makes of the published yearly file: a customer group with its total. */
function consumed(root: string, id: string): Obj {
  const document = readJsonFile(path.join(root, "data/tariffs/2026.json")) as TariffDocument;
  return JSON.parse(JSON.stringify(productYear(supplyProducts(document).find((p) => p.id === id)!, document.tariffs)));
}

const GROUP = { id: "erneuerbar-400d", name: "Energie Erneuerbar + Netz 400D", electricity: "electricity-energie-erneuerbar-ne7", grid: "grid-netz-400d-ne7" };

test("a dynamic tariff points to the day prices of this project", () => {
  const root = productRepo();
  setNow("2026-07-02T10:00:00Z");
  assert.equal(build(root), 0);
  const grid = readJsonFile(path.join(root, "data/tariffs/2026.json")).tariffs.find((t: Obj) => t.id === "grid-netz-400d-ne7");
  assert.deepEqual(grid.prices.dynamic, { url: `https://data.strompreise-schweiz.ch/muster/tariffs/current/${GRID}.json`, sourceUrl: SOURCE_URL });
  // The dynamic electricity tariff has no price source: it keeps its url and is reported.
  const checks = readJsonFile(path.join(root, "data/checks.json"));
  assert.ok(checks.tariffs[0].issues.some((i: Obj) => i.code === "dynamic_without_prices" && i.tariff === "electricity-energie-dynamisch-ne7"));
});

test("a day of a customer group has every component per quarter hour", () => {
  const root = productRepo();
  setNow("2026-07-02T10:00:00Z");
  writeJsonFile(stored(root, "2026-07-02"), makeDay("2026-07-02", { minutes: 60 }));
  writeJsonFile(path.join(root, "curation/2026.json"), { year: 2026, customerGroups: [GROUP] });
  assert.equal(build(root), 0);
  const document = readJsonFile(path.join(root, "data/tariffs/2026.json")) as TariffDocument;
  assert.deepEqual(document.customerGroups.map((g) => g.id), ["erneuerbar-400d"]);
  const day = readJsonFile(published(root, "2026-07-02")) as PriceDay;
  assert.deepEqual(priceDayIssues("2026-07-02.json", day), []);
  const doc = composeDay("2026-07-02", supplyProducts(document)[0], new Map(document.tariffs.map((t) => [t.id, t])), new Map([[GRID, day.prices]]));
  assert.equal(doc.prices.length, 96);
  assert.deepEqual(doc.prices[0], {
    start_timestamp: "2026-07-02T00:00:00+02:00",
    end_timestamp: "2026-07-02T00:15:00+02:00",
    // From the yearly file: base and summer price of the multilevel electricity tariff.
    electricity: [{ unit: "CHF_m", value: 3 }, { unit: "CHF_kWh", value: 0.09 }],
    // From the API. The API sends the monthly base, so it is not added from the yearly file.
    grid: [{ unit: "CHF_kWh", value: 0.11 }, { unit: "CHF_m", value: 5 }],
    metering: [{ unit: "CHF_m", value: 5 }],
    integrated: [{ unit: "CHF_kWh", value: 0.2 }],
  });
});

test("a day whose stored response is deleted disappears", () => {
  const root = productRepo();
  setNow("2026-07-02T10:00:00Z");
  writeJsonFile(stored(root, "2026-07-02"), makeDay("2026-07-02"));
  writeJsonFile(path.join(root, "curation/2026.json"), { year: 2026, customerGroups: [GROUP] });
  build(root);
  rmSync(stored(root, "2026-07-02"));
  build(root);
  assert.ok(!existsSync(published(root, "2026-07-02")));
});

test("checks.json lists incomplete days", () => {
  const root = productRepo();
  setNow("2026-11-14T10:00:00Z");
  writeJsonFile(stored(root, "2026-11-14"), makeDay("2026-11-14", { withoutKwh: true }));
  build(root);
  const checks = readJsonFile(path.join(root, "data/checks.json"));
  assert.deepEqual(checks.days, [{
    id: "grid-d", tariffs: [`2026/${GRID}`], days: 1,
    incomplete: [{ date: "2026-11-14", issues: ["96 of 96 intervals have no price per kWh"] }], notes: [], withoutTariff: [],
  }]);
  assert.equal(checks.summary.incompleteDays, 1);
  assert.equal(readJsonFile(published(root, "2026-11-14"))._meta.complete, false);
});

test("a day of a year without a tariff for its API stays in the sources", () => {
  const root = productRepo();
  setNow("2025-12-31T10:00:00Z");
  writeJsonFile(stored(root, "2025-12-31"), makeDay("2025-12-31"));
  writeJsonFile(stored(root, "2026-07-02"), makeDay("2026-07-02"));
  assert.equal(build(root), 0);
  assert.ok(!existsSync(path.join(root, "data/tariffs/2025")));
  assert.ok(existsSync(published(root, "2026-07-02")));
  const checks = readJsonFile(path.join(root, "data/checks.json"));
  assert.deepEqual(checks.days[0].withoutTariff, ["2025-12-31"]);
});

test("a customer group has every component and the total per window", () => {
  const root = productRepo();
  setNow("2026-07-02T10:00:00Z");
  writeJsonFile(path.join(root, "curation/2026.json"), {
    year: 2026,
    customerGroups: [{ id: "standard", electricity: "electricity-energie-erneuerbar-ne7", grid: "grid-netz-400st-ne7" }],
  });
  assert.equal(build(root), 0);
  const doc = consumed(root, "standard");
  assert.deepEqual(doc.missing, []);
  assert.deepEqual(Object.keys(doc.components), ["electricity", "grid", "metering"]);
  // Every regional fee tariff of the voltage level, apart from the total: one entry per tariff and location.
  const entry = (value: number) => ({ tariff: "regional-fees-abgaben-ne7", name: "Abgaben", tariffComment: "ohne MwSt.", fixed: [], energy: [{ unit: "CHF_kWh", value }] });
  assert.deepEqual(doc.regionalFees, {
    tariffs: ["regional-fees-abgaben-ne7"],
    cantons: [{ canton: "ZH", entries: [entry(0.0016)] }],
    municipalities: [{ number: 12389, name: "Menzingen", entries: [entry(0.0049)] }],
  });
  assert.deepEqual(doc.total.fixed, {
    electricity: [{ unit: "CHF_m", value: 3 }], grid: [{ unit: "CHF_m", value: 0 }], metering: [{ unit: "CHF_m", value: 5 }],
    total: [{ unit: "CHF_m", value: 8 }],
  });
  // Winter and summer of the electricity tariff, plus the constant grid price, over the whole day.
  assert.deepEqual(doc.total.windows, [
    { months: ["Jan", "Feb", "Mar", "Oct", "Nov", "Dec"], weekdays: ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"], from: "00:00", to: "23:59",
      electricity: [{ unit: "CHF_kWh", value: 0.13 }], grid: [{ unit: "CHF_kWh", value: 0.1 }], total: [{ unit: "CHF_kWh", value: 0.23 }] },
    { months: ["Apr", "May", "Jun", "Jul", "Aug", "Sep"], weekdays: ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"], from: "00:00", to: "23:59",
      electricity: [{ unit: "CHF_kWh", value: 0.09 }], grid: [{ unit: "CHF_kWh", value: 0.1 }], total: [{ unit: "CHF_kWh", value: 0.19 }] },
  ]);
  assert.deepEqual(doc.total.dynamic, []);
  const group = readJsonFile(path.join(root, "data/tariffs/2026.json")).customerGroups[0];
  assert.deepEqual(group, { id: "standard", name: "Energie Erneuerbar + Netz 400ST", basis: "standardBasegroup", electricity: "electricity-energie-erneuerbar-ne7",
    grid: "grid-netz-400st-ne7", metering: "metering-messung-ne7", regionalFees: ["regional-fees-abgaben-ne7"], derived: ["metering", "regionalFees"] });
});

test("windows of several components are cut into one set", () => {
  const tariff = (type: string, energy: Obj[]) => ({ id: type, tariffType: type, tariffForm: "multilevel", prices: { energy } }) as unknown as Tariff;
  const { total } = productTotal([
    tariff("electricity", [
      { months: [], weekdays: ["Mo", "Tu", "We", "Th", "Fr"], from: "07:00", to: "20:00", price: 0.2, priceUnit: "CHF/kWh" },
      { months: [], weekdays: ["Mo", "Tu", "We", "Th", "Fr"], from: "20:00", to: "07:00", price: 0.1, priceUnit: "CHF/kWh" },
      { months: [], weekdays: ["Sa", "Su"], from: "00:00", to: "23:59", price: 0.1, priceUnit: "CHF/kWh" },
    ]),
    tariff("grid", [
      { months: [], weekdays: [], from: "06:00", to: "22:00", price: 0.12, priceUnit: "CHF/kWh" },
      { months: [], weekdays: [], from: "22:00", to: "06:00", price: 0.08, priceUnit: "CHF/kWh" },
    ]),
  ]);
  const weekday = total.windows.filter((w) => (w.weekdays as string[]).includes("Mo"));
  assert.deepEqual(weekday.map((w) => [w.from, w.to, (w.total as Obj[])[0].value]), [
    ["00:00", "06:00", 0.18], ["06:00", "07:00", 0.22], ["07:00", "20:00", 0.32], ["20:00", "22:00", 0.22], ["22:00", "23:59", 0.18],
  ]);
  assert.deepEqual(total.windows.filter((w) => (w.weekdays as string[]).includes("Sa")).map((w) => [w.weekdays, w.from, w.to]), [
    [["Sa", "Su"], "00:00", "06:00"], [["Sa", "Su"], "06:00", "22:00"], [["Sa", "Su"], "22:00", "23:59"],
  ]);
});

test("metering options and the fees by canton and municipality are listed next to the total", () => {
  const root = productRepo();
  setNow("2026-07-02T10:00:00Z");
  const source = ekzLike();
  source.tariffs.push({ ...structuredClone(source.tariffs[5]), tariffName: "Messung Wandler", prices: { base: { price: 25, priceUnit: "CHF/M" } } });
  source.tariffs.push({ ...structuredClone(source.tariffs[6]), tariffName: "Gemeindeabgabe", prices: {
    municipalityTaxes: [{ municipalityNumber: 261, municipalityName: "Zürich", municipalityEnergy: [price(0.012)], municipalityComment: "Cap 24 CHF a year" }] } });
  source.tariffs.push({ ...structuredClone(source.tariffs[6]), tariffName: "Abgabe Zweitzähler", prices: {
    municipalityTaxes: [{ municipalityNumber: 261, municipalityName: "Zürich", municipalityEnergy: [price(0.005)] }] } });
  writeJsonFile(path.join(root, "curation/2026.source.json"), source);
  writeJsonFile(path.join(root, "curation/2026.json"), { year: 2026, customerGroups: [{
    id: "standard", electricity: "electricity-energie-erneuerbar-ne7", grid: "grid-netz-400st-ne7", metering: "metering-messung-ne7",
  }] });
  assert.equal(build(root), 0);
  const doc = consumed(root, "standard");
  // The metering tariff of the group is the hint, every metering tariff a choice.
  assert.deepEqual(doc.components.metering.options.map((o: Obj) => [o.id, o.fixed[0].value]), [["metering-messung-ne7", 5], ["metering-messung-wandler-ne7", 25]]);
  assert.deepEqual([doc.components.metering.basis, doc.components.metering.usual], ["choice", "metering-messung-ne7"]);
  // The total has no regional fees: they depend on the location.
  assert.ok(doc.total.windows.every((w: Obj) => !("regional_fees" in w)));
  // Every regional fee tariff of the voltage level, the one for second meters too: nothing is left out.
  assert.deepEqual(doc.regionalFees.tariffs, ["regional-fees-abgaben-ne7", "regional-fees-gemeindeabgabe-ne7", "regional-fees-abgabe-zweitzahler-ne7"]);
  assert.deepEqual(doc.regionalFees.cantons.map((c: Obj) => [c.canton, c.entries.map((e: Obj) => e.energy[0].value)]), [["ZH", [0.0016]]]);
  assert.deepEqual(doc.regionalFees.municipalities.map((m: Obj) => [m.number, m.name, m.entries.map((e: Obj) => [e.name, e.energy[0].value, e.comment, e.capped])]), [
    [12389, "Menzingen", [["Abgaben", 0.0049, undefined, undefined]]],
    [261, "Zürich", [["Abgabe Zweitzähler", 0.005, undefined, undefined], ["Gemeindeabgabe", 0.012, "Cap 24 CHF a year", true]]],
  ]);
});

test("with several metering tariffs the standard group leaves the choice to the customer", () => {
  const root = productRepo();
  setNow("2026-07-02T10:00:00Z");
  const source = ekzLike();
  for (const tariff of source.tariffs) tariff.standardBasegroup = ["Energie Erneuerbar", "Netz 400ST"].includes(tariff.tariffName);
  source.tariffs.push({ ...structuredClone(source.tariffs[5]), tariffName: "Messung Wandler", prices: { base: { price: 25, priceUnit: "CHF/M" } } });
  source.tariffs[5].tariffName = "Messung direkt";
  writeJsonFile(path.join(root, "curation/2026.source.json"), source);
  writeJsonFile(path.join(root, "curation/2026.json"), { year: 2026 });
  assert.equal(build(root), 0);
  const doc = consumed(root, "standard");
  assert.deepEqual([doc.missing, doc.components.metering.basis, doc.components.metering.tariff], [["metering"], "choice", undefined]);
  assert.deepEqual(doc.components.metering.options.map((o: Obj) => [o.tariffName, o.fixed[0].value]), [["Messung direkt", 5], ["Messung Wandler", 25]]);
  // A hint which one is usual, but not in the total.
  assert.equal(doc.components.metering.usual, doc.components.metering.options[0].id);
  assert.deepEqual(doc.total.fixed.total, [{ unit: "CHF_m", value: 3 }]);
});

// The fictional utility of SCHEMA.md: every case of regional fees.
const MUSTER = [
  { id: "kanton-a", tariffName: "Kantonale Abgaben", prices: { cantonalTaxes: [{ cantonName: "ZH", cantonEnergy: [price(0.0016)], cantonComment: "bis 500 MWh Jahresverbrauch" }] } },
  { id: "kanton-b", tariffName: "Kantonale Abgaben", prices: { cantonalTaxes: [{ cantonName: "ZH", cantonBase: { price: 66.67, priceUnit: "CHF/M" }, cantonComment: "ab 500 MWh Jahresverbrauch" }] } },
  { id: "konzession", tariffName: "Konzessionsabgabe", prices: { municipalityTaxes: [
    { municipalityNumber: 1, municipalityName: "Adorf", municipalityEnergy: [price(0.01)] },
    { municipalityNumber: 2, municipalityName: "Bdorf", municipalityEnergy: [price(0.015)] },
    { municipalityNumber: 3, municipalityName: "Cdorf", municipalityEnergy: [price(0.012)] },
    { municipalityNumber: 4, municipalityName: "Ddorf", municipalityEnergy: [price(0.02)] },
  ] } },
  { id: "energieabgabe", tariffName: "Energieabgabe", prices: { municipalityTaxes: [
    { municipalityNumber: 2, municipalityName: "Bdorf", municipalityEnergy: [price(0.003)] },
  ] } },
  { id: "konzession-zweitzaehler", tariffName: "Konzessionsabgabe", comment: "für Zweitzähler", prices: { municipalityTaxes: [
    { municipalityNumber: 3, municipalityName: "Cdorf", municipalityEnergy: [price(0.005)] },
  ] } },
].map((t) => ({ ...t, tariffType: "regional_fees", tariffForm: "constant" }) as unknown as Tariff);

test("regional fees are listed per location as published, one entry per tariff, nothing summed", () => {
  const notes = new Set<string>();
  const { cantons, municipalities } = regionalFeesOf(MUSTER, notes);
  const kwh = (value: number) => [{ unit: "CHF_kWh", value }];
  assert.deepEqual(cantons, [{ canton: "ZH", entries: [
    { tariff: "kanton-a", name: "Kantonale Abgaben", comment: "bis 500 MWh Jahresverbrauch", fixed: [], energy: kwh(0.0016) },
    { tariff: "kanton-b", name: "Kantonale Abgaben", comment: "ab 500 MWh Jahresverbrauch", fixed: [{ unit: "CHF_m", value: 66.67 }] },
  ] }]);
  // Different names are different fees (Bdorf), the same name usually variants of one fee (Cdorf).
  assert.deepEqual(municipalities.map((m) => [m.name, m.entries.map((e) => [e.tariff, e.energy?.[0].value])]), [
    ["Adorf", [["konzession", 0.01]]],
    ["Bdorf", [["energieabgabe", 0.003], ["konzession", 0.015]]],
    ["Cdorf", [["konzession", 0.012], ["konzession-zweitzaehler", 0.005]]],
    ["Ddorf", [["konzession", 0.02]]],
  ]);
  assert.equal(municipalities[2].entries[1].tariffComment, "für Zweitzähler");
  assert.deepEqual([...notes].sort(), [
    "Cdorf (3): 2 tariffs named Konzessionsabgabe (konzession, konzession-zweitzaehler), usually variants of one fee: exclude those a household does not pay with excludeRegionalFees of the customer group",
    "ZH: 2 tariffs named Kantonale Abgaben (kanton-a, kanton-b), usually variants of one fee: exclude those a household does not pay with excludeRegionalFees of the customer group",
  ]);
});

test("optional marks what a household usually does not pay, and nothing is left out", () => {
  const notes = new Set<string>();
  const { cantons, municipalities } = regionalFeesOf(MUSTER, notes, ["kanton-b", "konzession-zweitzaehler"]);
  assert.deepEqual(cantons[0].entries.map((e) => [e.tariff, e.optional]), [["kanton-a", undefined], ["kanton-b", true]]);
  assert.deepEqual(municipalities[2].entries.map((e) => [e.tariff, e.optional]), [["konzession", undefined], ["konzession-zweitzaehler", true]]);
  assert.deepEqual([...notes], []);
});

test("an excluded id covers the tariffs numbered after it, which differ only in their locations", () => {
  assert.ok(matchesId("konzession-ca5429", ["konzession-ca5429"]));
  assert.ok(matchesId("konzession-ca5429-12", ["konzession-ca5429"]));
  assert.ok(!matchesId("konzession-ca5429-zweit", ["konzession-ca5429"]));
  assert.ok(!matchesId("konzession-dbc6ab-2", ["konzession-ca5429"]));
  const muni = (id: string, number: number, value: number, comment?: string) => ({ id, tariffName: "Konzession", ...(comment ? { comment } : {}),
    tariffType: "regional_fees", tariffForm: "constant", prices: { municipalityTaxes: [{ municipalityNumber: number, municipalityName: `M${number}`, municipalityEnergy: [price(value)] }] } }) as unknown as Tariff;
  const notes = new Set<string>();
  const { municipalities } = regionalFeesOf([
    muni("konzession-ca5429", 1, 0.015), muni("konzession-ca5429-2", 2, 0.011),
    muni("konzession-dbc6ab", 1, 0.005, "für Zweitzähler"), muni("konzession-dbc6ab-2", 2, 0.005, "für Zweitzähler"),
  ], notes, ["konzession-dbc6ab"]);
  assert.deepEqual(municipalities.map((m) => m.entries.map((e) => [e.tariff, e.optional])), [
    [["konzession-ca5429", undefined], ["konzession-dbc6ab", true]],
    [["konzession-ca5429-2", undefined], ["konzession-dbc6ab-2", true]],
  ]);
  assert.deepEqual([...notes], []);
});

const feeTariff = (id: string, prices: Obj) => ({ id, tariffName: id, tariffType: "regional_fees", tariffForm: "constant", prices }) as unknown as Tariff;
// Shape of BKW 2027: Adelboden with 1 CHF/kWh and a cap in the comment.
const ADELBODEN = { municipalityNumber: 15137, municipalityName: "Adelboden", municipalityEnergy: [price(1)], municipalityComment: "Deckelung in CHF/a // Plafond en CHF/an: 24" };
const AESCHI = { municipalityNumber: 15508, municipalityName: "Aeschi (SO)", municipalityEnergy: [price(0.011)], municipalityComment: "Deckelung in CHF/a // Plafond en CHF/an: 300" };
const BOLLIGEN = { municipalityNumber: 352, municipalityName: "Bolligen", municipalityEnergy: [price(0.015)] };

test("regional fees: implausible prices and caps are warnings", () => {
  const issues = regionalFeeIssues([feeTariff("konzession", { municipalityTaxes: [ADELBODEN, AESCHI, BOLLIGEN] })]);
  assert.deepEqual(issues.map((i) => [i.severity, i.code, i.tariff]), [
    ["warning", "implausible_regional_fee", "konzession"],
    ["warning", "capped_regional_fee", undefined],
  ]);
  assert.match(issues[0].message, /^Adelboden \(15137\): 1 CHF\/kWh/);
  assert.match(issues[1].message, /^2 cantonal or municipal fees state a cap/);
  assert.ok(statesCap("max. CHF 300 pro Jahr"));
  assert.ok(!statesCap("Gemeindeabgabe Menzingen"));
  // BKW exports a missing cap as None or -.
  assert.ok(!statesCap("Deckelung in CHF/a // Plafond en CHF/an: None"));
  assert.ok(!statesCap("Deckelung in CHF/a // Plafond en CHF/an: -"));
});

test("regional fees a customer cannot tell apart are duplicates or ambiguous", () => {
  const found = (...taxes: Obj[]) => regionalFeeIssues(taxes.map((tax, i) => ({ ...feeTariff("konzession", { municipalityTaxes: [tax] }), id: `k-${i}` }) as Tariff))
    .filter((i) => i.code.endsWith("_regional_fee") && i.code !== "capped_regional_fee").map((i) => [i.code, i.params]);
  assert.deepEqual(found(BOLLIGEN, BOLLIGEN), [["duplicate_regional_fee", { place: "Bolligen (352)", count: 2 }]]);
  assert.deepEqual(found(BOLLIGEN, { ...BOLLIGEN, municipalityEnergy: [price(0.011)] }), [["ambiguous_regional_fee", { place: "Bolligen (352)", count: 2 }]]);
  // A comment tells them apart, as at EKZ.
  assert.deepEqual(found(BOLLIGEN, { ...BOLLIGEN, municipalityComment: "ab 500 MWh" }), []);
});

test("a product year flags caps and implausible fees", () => {
  const notes = new Set<string>();
  const fees = regionalFeesOf([
    feeTariff("jura", { cantonalTaxes: [{ cantonName: "JU", cantonEnergy: [price(0.002)] }] }),
    feeTariff("konzession", { municipalityTaxes: [ADELBODEN, AESCHI] }),
  ], notes);
  assert.deepEqual(fees.cantons.map((c) => c.canton), ["JU"]);
  assert.deepEqual(fees.municipalities.map((m) => [m.name, m.entries[0].capped, m.entries[0].implausible]), [["Adelboden", true, true], ["Aeschi (SO)", true, undefined]]);
  assert.deepEqual([...notes].sort(), [
    "2 locations have a cap in the comments of the utility (capped: true), which VSE cannot express: the price per kWh applies only up to the cap",
    "Adelboden (15137): 1 CHF/kWh, regional fees are 0 to about 0.08 CHF/kWh (comment: Deckelung in CHF/a // Plafond en CHF/an: 24): do not add it to a total",
  ]);
});

test("a component that is null is left out", () => {
  const raw = makeDay("2026-12-07");
  raw.prices.forEach((entry: Obj) => { entry.feed_in = null; });
  const { prices, notes } = read(raw);
  assert.ok(prices.every((entry) => !("feed_in" in entry)));
  assert.deepEqual(notes, ["left out component feed_in, which is null"]);
  assert.ok(checkDay("2026-12-07", prices).complete);
});

// ---------------------------------------------------------------------------------------------
// When a utility publishes

test("every stored version of a day is logged, and the index says when the source publishes", async () => {
  const root = productRepo();
  const log = () => readJsonFile(path.join(root, "data/sources/days/grid-d/publications.json"));
  // Like EKZ: first only the monthly base with the publication time of the yearly tariff.
  serve({
    "2026-07-01": makeDay("2026-07-01"),
    "2026-07-02": { ...makeDay("2026-07-02", { withoutKwh: true }), publication_timestamp: "2025-12-18T15:00:00+01:00" },
  });
  setNow("2026-07-01T09:00:00Z");
  await fetchPrices(root);
  serve({
    "2026-07-01": makeDay("2026-07-01"),
    "2026-07-02": { ...makeDay("2026-07-02"), publication_timestamp: "2026-07-01T17:50:00+02:00" },
  });
  setNow("2026-07-01T16:00:00Z");
  await fetchPrices(root);
  await fetchPrices(root); // unchanged: no new entry
  const entries = log().publications;
  assert.deepEqual(schemaIssues(log(), "publications"), []);
  assert.deepEqual(entries.map((e: Obj) => [e.date, e.retrieved_at, e.priced, e.complete]), [
    ["2026-07-01", "2026-07-01T11:00:00+02:00", 96, true],
    ["2026-07-02", "2026-07-01T11:00:00+02:00", 0, false],
    ["2026-07-02", "2026-07-01T18:00:00+02:00", 96, true],
  ]);
  assert.equal(build(root), 0);
  const [summary] = readJsonFile(path.join(root, "data/index.json")).publications;
  assert.equal(summary.source, "grid-d");
  assert.deepEqual(summary.tariffs, [GRID]);
  assert.equal(summary.log, "https://data.strompreise-schweiz.ch/muster/sources/days/grid-d/publications.json");
  // 2 July at 17:50 the day before. 1 July states 12:00, after it was retrieved at 11:00, so 11:00 counts.
  assert.deepEqual(summary.last, { date: "2026-07-02", published_at: "2026-07-01T17:50:00+02:00", basis: "utility", lead_minutes: 370 });
  assert.equal(summary.days, 2);
  assert.equal(summary.latest_lead_minutes, -660);
});

test("an implausible publication_timestamp gives way to the time of retrieval", () => {
  const entry = { date: "2026-07-02", retrieved_at: "2026-07-01T18:00:00+02:00", intervals: 96, priced: 96, complete: true };
  // The time of the yearly tariff, as EKZ sends it before the day is published.
  assert.deepEqual(publishedDay({ ...entry, publication_timestamp: "2025-12-18T15:00:00+01:00" }),
    { date: "2026-07-02", published_at: "2026-07-01T18:00:00+02:00", basis: "retrieved", lead_minutes: 360 });
  // Later than the retrieval: not possible.
  assert.equal(publishedDay({ ...entry, publication_timestamp: "2026-07-01T19:00:00+02:00" }).basis, "retrieved");
  assert.equal(publishedDay({ ...entry, publication_timestamp: null }).basis, "retrieved");
  // Published during the day itself.
  assert.equal(publishedDay({ ...entry, retrieved_at: "2026-07-02T15:00:00+02:00", publication_timestamp: "2026-07-02T14:02:00+02:00" }).lead_minutes, -842);
});

test("the summary takes the first complete version of each day in the window", () => {
  const day = (date: string, retrieved: string, complete = true) =>
    ({ date, retrieved_at: retrieved, publication_timestamp: null, intervals: 96, priced: complete ? 96 : 0, complete });
  const log = [
    day("2026-05-01", "2026-04-30T17:00:00+02:00"), // outside the window
    day("2026-06-30", "2026-06-29T18:00:00+02:00"),
    day("2026-07-01", "2026-06-30T12:00:00+02:00", false),
    day("2026-07-01", "2026-06-30T19:00:00+02:00"),
    day("2026-07-01", "2026-06-30T21:00:00+02:00"), // a correction, not the publication
    day("2026-07-02", "2026-07-01T17:00:00+02:00"),
  ];
  const summary = publicationSummary(log, "2026-07-01");
  assert.deepEqual([summary.days, summary.usual_lead_minutes, summary.latest_lead_minutes, summary.last?.date], [3, 360, 300, "2026-07-02"]);
  assert.deepEqual(publicationSummary([], "2026-07-01"), { days: 0, window_days: 30, usual_lead_minutes: null, latest_lead_minutes: null, last: null });
});
