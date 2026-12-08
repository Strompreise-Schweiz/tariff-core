import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { applyCuration, assignIds } from "../engine/core/curation.ts";
import { repairTariffFile } from "../engine/core/tariff-file.ts";
import { suggestProducts as suggest, withStandardProduct } from "../engine/core/products.ts";
import { usualMetering } from "../engine/core/metering.ts";
import { coverageProblems, documentIssues } from "../engine/core/rules.ts";
import { resolveProducts } from "../engine/core/product-spec.ts";
import type { CuratedProduct, Issue, Tariff, TariffDocument, TimePrice } from "../engine/core/types.ts";
import { build as buildUtility } from "../engine/build.ts";
import { parseJson, utf16Text } from "../engine/lib/files.ts";
import { ekzLike, price, readJsonFile, setNow, tempDir, writeJsonFile, type Obj } from "./helpers.ts";

/** Based on the example in NNMV annex 10, including its deviations from the OpenAPI. */
function nnmvLike(): Obj {
  const common = {
    dsoName: "Groupe E", dsoNumber: 10063012345, customerVoltageLevel: 7, customerType: "bis 100 MWh",
    startDate: "01.01.2026", endDate: "31.12.2026",
  };
  const day = (from: string, to: string, p: number) => ({ day: "*", from, to, price: p });
  return {
    tariffs: [
      { ...common, tariffType: "grid", tariffForm: "constant", tariffName: "Einheitstarif",
        prices: { base: 5.52, grid: [{ prices: [day("00:00", "00:00", 0.0802)] }], power: 0 } },
      { ...common, tariffType: "refund", tariffForm: "constant", tariffName: "Einheitstarif",
        prices: { base: 0, energy: [{ prices: [day("00:00", "00:00", -0.097)] }] } },
      { ...common, tariffType: "grid", tariffForm: "multilevel", tariffName: "Doppeltarif",
        prices: { base: 5.52, energy: [{ prices: [day("00:00", "07:00", 0.053), day("07:00", "21:00", 0.082), day("21:00", "00:00", 0.053)] }], power: 0 } },
      { ...common, tariffType: " regional_fees ", tariffForm: "constant", tariffName: "Abgaben",
        prices: { base: 0, municipalityTaxes: [{ municipalityNumber: 352, municipalityName: "Bolligen",
          prices: [day("00:00", "00:00", 0.015)], comment: "Maximum CHF 500 per year" }] } },
    ],
  };
}

function build(raw: Obj, curation: Obj = {}, year = 2026): [Obj, Issue[]] {
  const { document: repaired, repairs, problems } = repairTariffFile(raw);
  assert.deepEqual(problems, []);
  const { tariffs, applied, issues } = applyCuration(repaired.tariffs, curation);
  const document = {
    dsoName: repaired.dsoName, dsoNumber: repaired.dsoNumber, tariffs: assignIds(tariffs), products: curation.products ?? [],
    _meta: { schemaVersion: "2.0", vseVersion: "1.0.1", generator: { name: "t", version: "0", url: "https://x.example" }, year, pricesExcludeVat: true, source: [], repairs, corrections: applied },
  } as TariffDocument;
  return [document, [...issues, ...documentIssues(document, year)]];
}

const errors = (issues: Issue[]) => issues.filter((i) => i.severity === "error");
const codes = (issues: Issue[]) => new Set(issues.map((i) => i.code));

test("real shape passes with repairs logged", () => {
  const [document, issues] = build(ekzLike());
  assert.deepEqual(errors(issues), []);
  assert.deepEqual(new Set(document._meta.repairs.map((r: Obj) => r.code)), new Set());
  const energy = document.tariffs[0].prices.energy[0];
  // EKZ writes the whole day as 00:00 to 23:59, valid in VSE 1.0.1, so it stays as published.
  assert.deepEqual([energy.from, energy.to], ["00:00", "23:59"]);
  assert.ok(energy.weekdays.includes("Su"));
});

test("Sunday from VSE 1.0.0 is written as Su", () => {
  const raw = ekzLike();
  raw.tariffs[0].prices.energy[0].weekdays = ["Sa", "So"];
  const [document] = build(raw);
  assert.deepEqual(document.tariffs[0].prices.energy[0].weekdays, ["Sa", "Su"]);
  assert.ok(document._meta.repairs.some((r: Obj) => r.code === "weekday_spelling"));
});

test("unknown source fields survive", () => {
  const [document] = build(ekzLike());
  assert.equal(document.tariffs[0].standardBasegroup, true);
  assert.equal(document.tariffs[2].prices.refundStorage.url, "https://x.example/r");
});

test("NNMV example is repaired", () => {
  const [document, issues] = build(nnmvLike());
  assert.deepEqual(errors(issues), []);
  assert.equal(document.dsoNumber, 10063012345);
  const grid = document.tariffs[0];
  assert.equal(grid.startDate, "2026-01-01");
  assert.deepEqual(grid.prices.base, { price: 5.52, priceUnit: "CHF/M" });
  assert.equal(grid.prices.energy[0].price, 0.0802);
  assert.ok(!("power" in grid.prices));
  assert.equal(grid.prices.refundStorage.price, 0.097);
  assert.ok(!document.tariffs.some((t: Obj) => t.tariffType === "refund"));
  const fee = document.tariffs.find((t: Obj) => t.tariffType === "regional_fees");
  assert.equal(fee.prices.municipalityTaxes[0].municipalityEnergy[0].price, 0.015);
  assert.ok(fee.prices.municipalityTaxes[0].municipalityComment.startsWith("Maximum"));
});

test("the dso number from the tariffs becomes an integer", () => {
  const { repairs } = repairTariffFile(nnmvLike());
  assert.equal(repairs.find((r) => r.code === "dso_number_to_integer")?.detail, 'converted "10063012345" to an integer');
});

test("BKW deviations are repaired: date with time, numbers as text", () => {
  // Shape of the BKW file of November 2026: 1013 dates with time, 425 levels and 9 municipality numbers as text.
  const raw = ekzLike();
  raw.tariffs[0] = { ...raw.tariffs[0], startDate: "2026-01-01T00:00:00", endDate: "2026-12-31T00:00:00", customerVoltageLevel: "7" };
  raw.tariffs[6].prices.municipalityTaxes[0].municipalityNumber = "12389";
  const [document, issues] = build(raw);
  assert.deepEqual(errors(issues), []);
  const [first, , , , , , fees] = document.tariffs;
  assert.deepEqual([first.startDate, first.endDate, first.customerVoltageLevel], ["2026-01-01", "2026-12-31", 7]);
  assert.equal(fees.prices.municipalityTaxes[0].municipalityNumber, 12389);
  const codes = new Set(document._meta.repairs.map((r: Obj) => r.code));
  for (const code of ["datetime_to_date", "voltage_level_to_integer", "municipality_number_to_integer"]) assert.ok(codes.has(code), code);
});

test("a date with a time other than midnight is not repaired", () => {
  const raw = ekzLike();
  raw.tariffs[0].startDate = "2026-01-01T06:00:00";
  const [document, issues] = build(raw);
  assert.equal(document.tariffs[0].startDate, "2026-01-01T06:00:00");
  assert.ok(errors(issues).some((i) => i.code === "schema" && i.path?.endsWith("startDate")));
});

function uznachLike(): Obj {
  const raw = ekzLike();
  for (const tariff of raw.tariffs) {
    tariff.customerVoltageLevel = 0;
    tariff.endDate = "2099-12-31";
  }
  return raw;
}

test("defects from a real utility block publication", () => {
  // Defects Philipp found at EW Uznach: voltage level 0 and end date 2099.
  const [, issues] = build(uznachLike());
  assert.ok(issues.some((i) => i.code === "schema" && i.path?.includes("customerVoltageLevel")));
});

test("curation fixes defects and records the reason", () => {
  const curation = {
    overrides: ["electricity", "grid", "metering", "regional_fees"].map((kind) => ({
      match: { tariffType: kind }, set: { customerVoltageLevel: 7, endDate: "2026-12-31" }, reason: "Price sheet 2026",
    })),
    acceptIssues: [],
  };
  const [document, issues] = build(uznachLike(), curation);
  assert.deepEqual(errors(issues), []);
  assert.equal(document._meta.corrections[0].reason, "Price sheet 2026");
});

test("a stale curation rule is an error", () => {
  const [, issues] = build(ekzLike(), { overrides: [{ match: { tariffName: "does not exist" }, set: { comment: "x" }, reason: "r" }] });
  const stale = issues.find((i) => i.code === "curation_no_match");
  assert.equal(stale?.message, 'override matches nothing: {"tariffName":"does not exist"}');
});

test("a dotted override replaces prices", () => {
  const curation = { overrides: [{ match: { tariffName: "Netz 400F" }, set: { "prices.energy": [price(0.2)] }, reason: "JSON differs from the PDF" }] };
  const [document] = build(ekzLike(), curation);
  assert.equal(document.tariffs.find((t: Obj) => t.tariffName === "Netz 400F").prices.energy[0].price, 0.2);
});

function single(form: string, prices: Obj): Obj {
  return {
    tariffs: [{ tariffName: "T", tariffType: "grid", tariffForm: form, customerVoltageLevel: 7,
      startDate: "2026-01-01", endDate: "2026-12-31", customerType: "A", prices }],
    dsoName: "M", dsoNumber: 10000000001,
  };
}

const HASHED_IDS = ["regional-fees-abgaben-ne5-96b460", "regional-fees-abgaben-ne5-5f9da1"];

const formCases: [string, Obj, string][] = [
  ["constant", { energy: [price(0.1), price(0.2)] }, "constant_with_several_prices"],
  ["constant", { energy: [price(0.1, { from: "07:00", to: "20:00" })] }, "constant_with_time_window"],
  ["multilevel", { energy: [price(0.1, { from: "07:00", to: "20:00" }), price(0.2, { from: "21:00", to: "07:00" })] }, "energy_time_gap"],
  ["multilevel", { energy: [price(0.1, { from: "07:00", to: "21:00" }), price(0.2, { from: "20:00", to: "07:00" })] }, "energy_time_overlap"],
  ["constant", { energy: [price(28.8)] }, "implausible_energy_price"],
];
for (const [form, prices, code] of formCases) {
  test(`form rule ${code}`, () => {
    const [, issues] = build(single(form, prices));
    assert.ok(codes(errors(issues)).has(code));
  });
}

test("a dynamic tariff needs a url", () => {
  const [, issues] = build(single("dynamic", { base: { price: 1, priceUnit: "CHF/M" } }));
  assert.ok(issues.some((i) => i.code === "schema"));
});

test("an overnight window covers the day", () => {
  const entries = [price(0.1, { from: "07:00", to: "21:00" }), price(0.05, { from: "21:00", to: "07:00" })];
  assert.deepEqual(coverageProblems(entries as TimePrice[]), { gaps: [], overlaps: [] });
});

test("a weekend low tariff covers the week", () => {
  const weekday = ["Mo", "Tu", "We", "Th", "Fr"];
  const entries = [
    price(0.1, { weekdays: weekday, from: "07:00", to: "20:00" }),
    price(0.05, { weekdays: weekday, from: "20:00", to: "07:00" }),
    price(0.05, { weekdays: ["Sa", "Su"] }),
  ];
  assert.deepEqual(coverageProblems(entries as TimePrice[]), { gaps: [], overlaps: [] });
});

test("duplicate names get distinct ids", () => {
  const raw = ekzLike();
  raw.tariffs.push({ ...structuredClone(raw.tariffs.at(-1)), customerType: "Above 500 MWh" });
  const [document, issues] = build(raw);
  const ids = document.tariffs.map((t: Obj) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(errors(issues), []);
});

test("ids are stable", () => {
  const ids = build(ekzLike())[0].tariffs.map((t: Obj) => t.id);
  assert.deepEqual(ids, build(ekzLike())[0].tariffs.map((t: Obj) => t.id));
  assert.deepEqual(ids.slice(-2), ["regional-fees-abgaben-ne7", "regional-fees-abgaben-ne5"]);
  // A change here renames published tariffs, which breaks references in curation/<year>.json.
  const raw = ekzLike();
  raw.tariffs.push({ ...structuredClone(raw.tariffs.at(-1)), customerType: "Above 500 MWh" });
  delete raw.tariffs.at(-1).url;
  assert.deepEqual(build(raw)[0].tariffs.slice(-2).map((t: Obj) => t.id), HASHED_IDS);
});

test("suggestions pair static and dynamic correctly", () => {
  const [document] = build(ekzLike());
  assert.deepEqual(new Set(suggest(document as TariffDocument).map((p) => p.name)),
    new Set(["Energie Erneuerbar + Netz 400ST", "Energie Erneuerbar + Netz 400F", "Energie Dynamisch + Netz 400D"]));
});

test("product rules", () => {
  const [document] = build(ekzLike());
  const ids = Object.fromEntries(document.tariffs.filter((t: Obj) => t.customerVoltageLevel === 7).map((t: Obj) => [t.tariffName, t.id]));
  const resolved = resolveProducts([{ id: "p", name: "P", components: { electricity: { tariff: ids["Netz 400ST"], basis: "curated" }, grid: "missing" } }], document.tariffs);
  document.products = resolved.products;
  const found = codes(errors([...resolved.issues, ...documentIssues(document as TariffDocument, 2026)]));
  for (const code of ["product_wrong_slot", "product_unknown_tariff", "curated_without_source"]) assert.ok(found.has(code), code);
});

test("each component says where its choice comes from", () => {
  const raw = ekzLike();
  for (const tariff of raw.tariffs) tariff.standardBasegroup = ["Energie Erneuerbar", "Netz 400ST"].includes(tariff.tariffName);
  const [document] = build(raw);
  const ids = Object.fromEntries(document.tariffs.filter((t: Obj) => t.customerVoltageLevel === 7).map((t: Obj) => [t.tariffName, t.id]));
  const curated = { id: "standard", name: "Standard", default: true, components: {
    electricity: ids["Energie Erneuerbar"], grid: ids["Netz 400ST"], metering: ids["Messung"],
  } };
  const { products, issues } = resolveProducts([curated], document.tariffs);
  assert.deepEqual(issues, []);
  assert.deepEqual(Object.fromEntries(Object.entries(products[0].components).map(([slot, c]) => [slot, c.basis])),
    { electricity: "standardBasegroup", grid: "standardBasegroup", metering: "only" });
  assert.deepEqual(products[0].regionalFees, { tariffs: [ids["Abgaben"]] });
  // With a second metering tariff at the same level, the choice is no longer given: it is a suggestion.
  const second = { ...structuredClone(document.tariffs.find((t: Obj) => t.id === ids["Messung"])), id: "metering-wandler-ne7", tariffName: "Wandler" };
  const open = resolveProducts([curated], [...document.tariffs, second]);
  assert.equal(open.products[0].components.metering!.basis, "suggested");
  // A person who checked it names the source.
  const sourced = resolveProducts([{ ...curated, sourceUrl: "https://example.ch/preise.pdf" }], [...document.tariffs, second]);
  assert.equal(sourced.products[0].components.metering!.basis, "curated");
  const wrong = resolveProducts([{ ...curated, components: { ...curated.components, grid: { tariff: ids["Netz 400F"], basis: "standardBasegroup" as const } } }], document.tariffs);
  assert.deepEqual(wrong.issues.map((i) => i.code), ["basis_not_standard"]);
});

/** ekzLike with the given tariffs marked as standard. */
function marked(...names: string[]): Obj {
  const raw = ekzLike();
  for (const tariff of raw.tariffs) tariff.standardBasegroup = names.includes(tariff.tariffName);
  return raw;
}

test("the standard product is made from what the utility marks, and only from an unambiguous pair", () => {
  const products = (raw: Obj) => withStandardProduct(build(raw)[0] as TariffDocument).products;
  const raw = marked("Energie Erneuerbar", "Netz 400ST");
  const [product, ...more] = products(raw);
  assert.deepEqual([product.id, product.name, product.default, more.length], ["standard", "Energie Erneuerbar + Netz 400ST", true, 0]);
  assert.deepEqual(Object.values(product.components).map((c) => c.basis), ["standardBasegroup", "standardBasegroup", "only"]);
  // Several metering tariffs: none is in the total, the customer chooses. Both cost the same here, so the
  // first is the hint.
  raw.tariffs.push({ ...structuredClone(raw.tariffs[5]), tariffName: "Messung Wandler" });
  assert.deepEqual(products(raw)[0].components.metering, { basis: "choice", options: ["metering-messung-ne7", "metering-messung-wandler-ne7"], usual: "metering-messung-ne7" });
  assert.deepEqual(products(marked("Energie Erneuerbar")), []);
  assert.deepEqual(products(marked("Energie Erneuerbar", "Netz 400ST", "Netz 400F")), []);
  const otherLevel = marked("Energie Erneuerbar", "Netz 400ST");
  otherLevel.tariffs[0].customerVoltageLevel = 5;
  assert.deepEqual(products(otherLevel), []);
  assert.ok(codes(build(otherLevel)[1]).has("standard_tariffs_do_not_fit"));
});

test("the usual metering tariff of a household is direct metering, if the names tell", () => {
  const tariff = (tariffName: string, price: number, customerType = "") => ({ id: tariffName, tariffName, customerType, prices: { base: { price, priceUnit: "CHF/M" } } }) as unknown as Tariff;
  const usual = (...tariffs: Tariff[]) => usualMetering(tariffs)?.id;
  assert.equal(usual(tariff("Messung indirekt Netzebene 7", 25), tariff("Messung direkt Netzebene 7", 5), tariff("Virtueller Messpunkt", 1.5)), "Messung direkt Netzebene 7");
  assert.equal(usual(tariff("NS mit Wandlermessung", 16), tariff("NS ohne Wandlermessung", 5.5)), "NS ohne Wandlermessung");
  assert.equal(usual(tariff("WM7 2027", 12), tariff("DM7 2027", 5)), "DM7 2027");
  assert.equal(usual(tariff("B", 12, "Basse tension avec mesure par transformateur"), tariff("A", 6, "Basse tension sans mesure par transformateur")), "A");
  assert.equal(usual(tariff("Comptage moyenne tension avec mesure directe", 50), tariff("Comptage basse tension avec mesure directe", 6.7)), "Comptage basse tension avec mesure directe");
  // The name counts before the customer group.
  assert.equal(usual(tariff("NS Wandlermessung", 10, "0.4kV"), tariff("NS Direktmessung", 6, "Direktmessung (0.4kV)")), "NS Direktmessung");
  // All cost the same: any is right, but not the one of a building site.
  assert.equal(usual(tariff("Standard 1", 7, "Baustrom"), tariff("Standard 2", 7, "Basis")), "Standard 2");
  // Not clear: nothing is suggested.
  assert.equal(usual(tariff("Messung", 5), tariff("Messung Gewerbe", 14)), undefined);
  assert.equal(usual(tariff("Haushalt direkt", 5), tariff("Gewerbe direkt", 14)), undefined);
  assert.equal(usual(), undefined);
});

test("a curated default product replaces the automatic one", () => {
  const [document] = build(marked("Energie Erneuerbar", "Netz 400ST"));
  const { products } = resolveProducts([{ id: "eigenes", name: "Eigenes", default: true,
    components: { electricity: "electricity-energie-erneuerbar-ne7", grid: "grid-netz-400f-ne7" } }], document.tariffs);
  assert.deepEqual(withStandardProduct({ ...document, products } as TariffDocument).products.map((p) => p.id), ["eigenes"]);
});

function repo(source: Obj | string): string {
  const root = tempDir();
  writeJsonFile(path.join(root, "curation/source.json"), source);
  writeJsonFile(path.join(root, "config/source.json"), {
    slug: "muster", name: "Muster", vse_id: "CH10000000001", prices: [],
    tariffs: [{ name: "main", file: "curation/source.json" }],
  });
  setNow("2026-11-02T10:00:00Z");
  return root;
}

test("a multi-year source is split by year", () => {
  // EKZ publishes 2026 and 2027 in one file.
  const raw = ekzLike();
  const nextYear = { ...structuredClone(raw.tariffs[0]), startDate: "2027-01-01", endDate: "2027-12-31" };
  raw.tariffs.push(nextYear);
  const root = repo(raw);
  assert.equal(buildUtility(root), 0);
  assert.equal(readJsonFile(path.join(root, "data/tariffs/2027.json")).tariffs.length, 1);
  assert.deepEqual(readFileSync(path.join(root, "data/tariffs/current.json")), readFileSync(path.join(root, "data/tariffs/2026.json")));
  const index = readJsonFile(path.join(root, "data/index.json"));
  assert.deepEqual(Object.keys(index.tariffs.years), ["2026", "2027"]);
});

test("a failed year keeps the previous file online", () => {
  const root = repo(ekzLike());
  assert.equal(buildUtility(root), 0);
  const good = readFileSync(path.join(root, "data/tariffs/2026.json"));
  writeJsonFile(path.join(root, "curation/source.json"), uznachLike());
  assert.ok(buildUtility(root) > 0);
  assert.deepEqual(readFileSync(path.join(root, "data/tariffs/2026.json")), good);
  const year = readJsonFile(path.join(root, "data/checks.json")).tariffs[0];
  assert.deepEqual([year.published, year.online], [false, true]);
});

test("a rerun writes nothing", () => {
  const root = repo(ekzLike());
  buildUtility(root);
  const first = readFileSync(path.join(root, "data/tariffs/2026.json"));
  setNow("2026-11-03T10:00:00Z");
  buildUtility(root);
  assert.deepEqual(readFileSync(path.join(root, "data/tariffs/2026.json")), first);
});

test("a source with a byte order mark is read", () => {
  const root = repo(`﻿${JSON.stringify(ekzLike())}`);
  assert.equal(buildUtility(root), 0);
});

/** Shape of the EKZ 2027 data: four grid clusters, no voltage level on electricity, metering and fees. */
function ekz2027Like(): Obj {
  const raw = ekzLike();
  const tariffs = raw.tariffs.filter((t: Obj) => ["Energie Dynamisch", "Messung"].includes(t.tariffName)
    || (t.tariffName === "Abgaben" && t.customerVoltageLevel === 7));
  for (const tariff of tariffs) delete tariff.customerVoltageLevel;
  const template = raw.tariffs.find((t: Obj) => t.tariffName === "Netz 400D");
  for (let cluster = 1; cluster <= 4; cluster++) {
    tariffs.push({ ...structuredClone(template), tariffName: `Netz 400D Cluster ${cluster}`,
      prices: { dynamic: { url: `https://api.example.ch/v1/tariffs?tariff_name=grid_400D${cluster}_inclFees` } } });
  }
  raw.tariffs = tariffs;
  return raw;
}

test("only a grid tariff needs a voltage level, and none is invented", () => {
  const [document, issues] = build(ekz2027Like());
  assert.deepEqual(errors(issues), []);
  assert.ok(!codes(issues).has("missing_voltage_level"));
  const energy = document.tariffs.find((t: Obj) => t.tariffType === "electricity");
  assert.ok(!("customerVoltageLevel" in energy));
  assert.equal(energy.id, "electricity-energie-dynamisch");
  const raw = ekz2027Like();
  delete raw.tariffs.find((t: Obj) => t.tariffType === "grid").customerVoltageLevel;
  assert.ok(codes(errors(build(raw)[1])).has("missing_voltage_level"));
});

test("only one standard tariff per type", () => {
  const [, issues] = build(ekzLike());
  assert.ok(codes(issues).has("several_standard_tariffs"));
  const raw = ekzLike();
  for (const tariff of raw.tariffs) tariff.standardBasegroup = tariff.tariffName === "Netz 400ST";
  assert.ok(!codes(build(raw)[1]).has("several_standard_tariffs"));
});

test("standardBasegroup is for electricity and grid only", () => {
  const flagged = (types: string[]) => {
    const raw = ekzLike();
    for (const tariff of raw.tariffs) tariff.standardBasegroup = types.includes(tariff.tariffType);
    return build(raw)[1].filter((i) => i.code === "standard_not_applicable").map((i) => i.severity);
  };
  assert.deepEqual(flagged(["electricity", "grid"]), []);
  assert.deepEqual(flagged(["metering"]), ["warning"]);
  assert.deepEqual(flagged(["regional_fees"]), ["warning", "warning"]);
});

test("each cluster becomes its own product", () => {
  const [document] = build(ekz2027Like());
  const products = suggest(document as TariffDocument);
  assert.deepEqual(new Set(products.map((p) => p.components.grid)), new Set([1, 2, 3, 4].map((n) => `grid-netz-400d-cluster-${n}-ne7`)));
  assert.deepEqual(new Set(products.map((p) => p.components.electricity)), new Set(["electricity-energie-dynamisch"]));
});

test("a product selection is valid", () => {
  const [document] = build(ekz2027Like());
  const product: Obj = suggest(document as TariffDocument)[0];
  product.selection = { kind: "grid-cluster", value: "1", howToFind: "Shown in myEKZ" };
  document.products = resolveProducts([product as CuratedProduct], document.tariffs).products;
  assert.deepEqual(errors(documentIssues(document as TariffDocument, 2026)), []);
});

test("a tariff with an error of its own is left out and the year is published", () => {
  // Shape of BKW 2026: a municipality number "#N/A", an Excel error in the export.
  const raw = ekzLike();
  raw.tariffs[6].prices.municipalityTaxes[0].municipalityNumber = "#N/A";
  const root = repo(raw);
  assert.equal(buildUtility(root), 0);
  const document = readJsonFile(path.join(root, "data/tariffs/2026.json"));
  assert.equal(document.tariffs.length, ekzLike().tariffs.length - 1);
  const year = readJsonFile(path.join(root, "data/checks.json")).tariffs[0];
  assert.deepEqual(year.excluded.map((t: Obj) => [t.id, t.tariffName]), [["regional-fees-abgaben-ne7", "Abgaben"]]);
  assert.equal(year.excluded[0].problems[0], 'prices/municipalityTaxes/0/municipalityNumber: must be integer, is "#N/A"');
  assert.deepEqual(year.excluded[0].issues[0], { code: "schema", path: "prices/municipalityTaxes/0/municipalityNumber", value: '"#N/A"' });
  assert.equal(year.published, true);
});

test("a broken standard tariff costs the standard product, not the year", () => {
  const raw = marked("Energie Erneuerbar", "Netz 400ST");
  raw.tariffs[0].prices.energy[0].price = 13; // Rappen instead of francs
  const root = repo(raw);
  assert.equal(buildUtility(root), 0);
  assert.deepEqual(readJsonFile(path.join(root, "data/tariffs/2026.json")).products, []);
  const year = readJsonFile(path.join(root, "data/checks.json")).tariffs[0];
  assert.deepEqual(year.excluded[0].issues, [{ code: "implausible_energy_price", params: { price: 13 } }]);
  // The utility does mark an electricity tariff.
  assert.ok(!year.issues.some((i: Obj) => i.code === "no_standard_tariff"));
});

test("checks.json says who has to act on an issue, with the values to translate it", () => {
  const raw = marked("Netz 400ST");
  raw.tariffs[6].prices.municipalityTaxes[0].municipalityEnergy[0].price = 1;
  raw.tariffs[3].tariffForm = "multilevel";
  const root = repo(raw);
  assert.equal(buildUtility(root), 0);
  const { issues } = readJsonFile(path.join(root, "data/checks.json")).tariffs[0];
  const found = (code: string) => issues.filter((i: Obj) => i.code === code).map((i: Obj) => [i.owner, i.tariffName, i.params]);
  assert.deepEqual(found("no_standard_tariff"), [["utility", undefined, { type: "electricity" }]]);
  assert.deepEqual(found("implausible_regional_fee"), [["utility", "Abgaben", { place: "Menzingen (12389)", price: 1 }]]);
  assert.deepEqual(found("multilevel_with_single_price"), [["none", "Netz 400F", undefined]]);
  assert.ok(found("dynamic_without_prices").every(([owner]: string[]) => owner === "project"));
});

test("a left-out fee tariff is removed from the regional fees of a product", () => {
  const raw = ekzLike();
  raw.tariffs[6].prices.municipalityTaxes[0].municipalityNumber = "#N/A";
  const root = repo(raw);
  writeJsonFile(path.join(root, "curation/2026.json"), { year: 2026, products: [{
    id: "p", name: "P",
    components: { electricity: "electricity-energie-erneuerbar-ne7", grid: "grid-netz-400st-ne7" },
    regionalFees: { optional: ["regional-fees-abgaben-ne7"] },
  }] });
  assert.equal(buildUtility(root), 0);
  const year = readJsonFile(path.join(root, "data/checks.json")).tariffs[0];
  assert.deepEqual(year.excluded.map((t: Obj) => t.id), ["regional-fees-abgaben-ne7"]);
  const doc = readJsonFile(path.join(root, "data/tariffs/2026.json"));
  assert.deepEqual(doc.products[0].regionalFees, { tariffs: [] });
});

test("windows follow VSE 1.0.1: 23:59 ends the day, from is less than to", () => {
  const raw = single("multilevel", { energy: [
    price(0.1, { from: "07:00", to: "21:00" }),
    price(0.05, { from: "21:00", to: "07:00" }),
  ] });
  const [document, issues] = build(raw);
  assert.deepEqual(errors(issues), []);
  assert.deepEqual(document.tariffs[0].prices.energy.map((e: Obj) => [e.from, e.to, e.price]),
    [["07:00", "21:00", 0.1], ["21:00", "23:59", 0.05], ["00:00", "07:00", 0.05]]);
  assert.ok(document._meta.repairs.some((r: Obj) => r.code === "overnight_window_split"));
});

test("an end of day as 00:00 or 24:00 becomes 23:59, and 00:00 to 23:59 counts as the whole day", () => {
  const raw = single("multilevel", { energy: [
    price(0.1, { from: "00:00", to: "07:00" }),
    price(0.2, { from: "07:00", to: "24:00" }),
  ] });
  const [document, issues] = build(raw);
  assert.deepEqual(errors(issues), []);
  assert.deepEqual(document.tariffs[0].prices.energy.map((e: Obj) => [e.from, e.to]), [["00:00", "07:00"], ["07:00", "23:59"]]);
  const [constant, constantIssues] = build(single("constant", { energy: [price(0.1, { from: "00:00", to: "24:00" })] }));
  assert.deepEqual([constant.tariffs[0].prices.energy[0].from, constant.tariffs[0].prices.energy[0].to], ["00:00", "23:59"]);
  assert.deepEqual(errors(constantIssues), []);
});

test("the file states its VSE version and engine, checks.json what the source followed", () => {
  const root = repo(ekzLike());
  assert.equal(buildUtility(root), 0);
  const meta = readJsonFile(path.join(root, "data/tariffs/2026.json"))._meta;
  assert.equal(meta.vseVersion, "1.0.1");
  assert.deepEqual([meta.generator.name, typeof meta.generator.version], ["tariff-core", "string"]);
  // The source writes Su like EKZ, which only 1.0.1 allows.
  const vse = readJsonFile(path.join(root, "data/checks.json")).sources.tariffs[0].vse;
  assert.deepEqual([vse["1.0.0"].valid, vse["1.0.1"].valid], [false, true]);
});

test("the pair the utility marks as standard is suggested as the default product", () => {
  const document = ekzLike();
  for (const tariff of document.tariffs) tariff.standardBasegroup = ["Energie Erneuerbar", "Netz 400ST"].includes(tariff.tariffName);
  const documented = { ...document, tariffs: assignIds(document.tariffs) };
  const defaults = suggest(documented as TariffDocument).filter((p) => p.default);
  assert.deepEqual(defaults.map((p) => [p.id, p.name]), [["standard", "Energie Erneuerbar + Netz 400ST"]]);
  // Without an unambiguous pair there is no default.
  assert.ok(!suggest({ ...ekzLike(), tariffs: assignIds(ekzLike().tariffs) } as TariffDocument).some((p) => p.default));
});

test("a gap of one minute between two windows is closed at the quarter hour", () => {
  const raw = single("multilevel", { energy: [
    price(0.05, { from: "00:00", to: "06:59" }),
    price(0.1, { from: "07:00", to: "20:00" }),
    price(0.05, { from: "20:01", to: "23:59" }),
  ] });
  const [document, issues] = build(raw);
  assert.deepEqual(errors(issues), []);
  assert.deepEqual(document.tariffs[0].prices.energy.map((e: Obj) => [e.from, e.to]), [["00:00", "07:00"], ["07:00", "20:00"], ["20:00", "23:59"]]);
  assert.equal(document._meta.repairs.find((r: Obj) => r.code === "minute_gap_closed")?.count, 2);
});

test("a gap of more than one minute stays an error", () => {
  const raw = single("multilevel", { energy: [price(0.05, { from: "00:00", to: "06:30" }), price(0.1, { from: "07:00", to: "23:59" })] });
  const [document, issues] = build(raw);
  assert.ok(codes(errors(issues)).has("energy_time_gap"));
  assert.ok(!document._meta.repairs.some((r: Obj) => r.code === "minute_gap_closed"));
});

test("a dynamic url without a scheme gets https, a text stays invalid", () => {
  const url = (value: string) => (repairTariffFile(single("dynamic", { dynamic: { url: value } })).document.tariffs[0] as Obj).prices.dynamic.url;
  assert.equal(url("www.aew.ch/dynamic"), "https://www.aew.ch/dynamic");
  assert.equal(url("https://api.example.ch/v1"), "https://api.example.ch/v1");
  assert.equal(url("URL wird auf der Webseite bekannt gegeben."), "URL wird auf der Webseite bekannt gegeben.");
});

test("a UTF-16 file is read, also with the newline byte writeFile adds", () => {
  const little = Buffer.from('﻿{"a":"ä"}', "utf16le");
  for (const data of [little, Buffer.concat([little, Buffer.from("\n")]), Buffer.from(little).swap16()]) {
    assert.deepEqual(parseJson(utf16Text(data)!), { a: "ä" });
  }
  assert.equal(utf16Text(Buffer.from("{}")), undefined);
});
