import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { parse } from "yaml";

import { readResponse, type ApiResponse } from "../engine/core/price-day.ts";
import { checkDayFormats } from "../engine/lib/conformance.ts";
import { tempDir, writeJsonFile, type Obj } from "./helpers.ts";

const definition = (version: string) => parse(readFileSync(new URL(`../schemas/smartgridready/dynamic_tariff_vse_openapi_${version}.yaml`, import.meta.url), "utf8"));
const content = (version: string): Obj => definition(version).paths["/tariffs"].get.responses["200"].content["application/json"];
const v1Example = (): Obj => content("v1").example;
const v2Example = (name: "minimal" | "complete" = "complete"): Obj => content("v2").examples[name].value;

/** The first interval and the notes, after removing components from the complete example of version 2. */
function readWithout(...components: string[]) {
  const raw = v2Example();
  for (const component of components) delete raw.prices[0][component];
  const { prices, notes } = readResponse(raw as ApiResponse, {});
  return { entry: prices[0], notes };
}

function check(...responses: unknown[]) {
  const root = tempDir();
  return checkDayFormats(responses.map((response, i) => {
    const file = path.join(root, `${i}.json`);
    writeJsonFile(file, response);
    return file;
  }));
}

test("version 2 is written as version 1: national fees in grid, metering in no component", () => {
  const { entry, notes } = readWithout();
  assert.deepEqual(entry, {
    start_timestamp: "2026-02-01T00:00:00+01:00",
    end_timestamp: "2026-02-01T00:15:00+01:00",
    grid: [{ unit: "CHF_kWh", value: 0.1096 }, { unit: "CHF_m", value: 3 }, { unit: "CHF_kW_m", value: 2 }, { unit: "CHF_kVarh", value: 0.04 }],
    electricity: [{ unit: "CHF_kWh", value: 0.091 }, { unit: "CHF_m", value: 5 }],
    regional_fees: [{ unit: "CHF_kWh", value: 0.0065 }],
    integrated: [{ unit: "CHF_kWh", value: 0.2006 }, { unit: "CHF_kW_m", value: 2 }, { unit: "CHF_kVarh", value: 0.04 }],
    feed_in: [{ unit: "CHF_kWh", value: 0.081 }],
  });
  assert.deepEqual(notes, [
    "added national_fees to grid", "left out dso_complete", "left out integrated_complete", "left out metering", "left out refund",
    "left out the base of integrated, which includes metering", "read format version 2",
  ]);
});

test("the price per kWh of grid is the same from national_fees and from dso", () => {
  const all = readWithout().entry.grid;
  assert.deepEqual(readWithout("national_fees").entry.grid, all);
  const dsoOnly = readWithout("grid", "national_fees");
  assert.deepEqual(dsoOnly.entry.grid, (all as Obj[]).filter((price) => price.unit !== "CHF_m"));
  assert.ok(dsoOnly.notes.includes("left out the base of dso, which includes metering"));
});

test("grid alone is marked, national fees alone are left out", () => {
  const { prices, notes } = readResponse(v2Example("minimal") as ApiResponse, {});
  assert.deepEqual(prices[0].grid, [{ unit: "CHF_kWh", value: 0.083 }, { unit: "CHF_m", value: 3 }]);
  assert.ok(notes.includes("grid has no national_fees next to it: the national fees may be missing"));
  assert.ok(!("grid" in readWithout("grid", "dso").entry));
});

test("responses are checked against both versions of the template", () => {
  assert.equal(check(), undefined);
  const results = check(v1Example(), v2Example(), "not JSON")!;
  assert.deepEqual([results.v1.valid, results.v1.invalid, results.v2.valid, results.v2.invalid], [1, 2, 1, 2]);
  assert.equal(results.v2.latest.summary[0].message, "not valid JSON");
});

test("timestamps without seconds, as at CKW, do not follow version 1", () => {
  const raw = v1Example();
  raw.prices[0].start_timestamp = "2026-12-03T23:00Z";
  const { v1 } = check(raw)!;
  assert.equal(v1.latest.valid, false);
  assert.equal(v1.latest.summary[0].path, "prices/*/start_timestamp");
});
