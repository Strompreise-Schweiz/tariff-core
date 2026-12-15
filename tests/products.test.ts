import assert from "node:assert/strict";
import { test } from "node:test";

import { assignIds } from "../engine/core/curation.ts";
import { publishedProducts, supplyProducts, usualRegionalFees } from "../engine/core/products.ts";
import { productYear } from "../engine/core/product-year.ts";
import type { RegionalTax, Tariff } from "../engine/core/types.ts";

const energy = (price: number) => [{ from: "00:00", to: "23:59", months: [], weekdays: [], price, priceUnit: "CHF/kWh" }];
const canton = (price: number, cantonComment = ""): RegionalTax => ({ cantonName: "NW", cantonEnergy: energy(price), cantonComment });
const base = { tariffForm: "constant", startDate: "2027-01-01", endDate: "2027-12-31" };

type Given = [name: string, customerType: string, ...taxes: RegionalTax[]];
const fee = ([tariffName, customerType, ...cantonalTaxes]: Given) => ({ ...base, tariffName, tariffType: "regional_fees", customerType, prices: { cantonalTaxes } });
const tariff = (tariffType: string, tariffName: string, customerType = "Haushalt", more = {}) =>
  ({ ...base, tariffName, tariffType, customerType, prices: { energy: energy(0.1) }, ...more });

/** The names of the fees a household pays, next to a standard grid tariff. */
function usual(fees: Given[], grid = "Netz", customerType = "Haushalt"): string[] {
  const tariffs = assignIds(fees.map(fee) as unknown as Tariff[]);
  const ids = usualRegionalFees(tariffs, [tariff("grid", grid, customerType) as unknown as Tariff]);
  return ids.map((id) => tariffs.find((t) => t.id === id)!).map((t) => t.tariffName);
}

test("of a fee per network level a household pays the one of level 7", () => {
  assert.deepEqual(usual([["Konzession NE3", "", canton(0.01)], ["Konzession NE5", "", canton(0.01)], ["Konzession NE7", "", canton(0.01)]]), ["Konzession NE7"]);
  assert.deepEqual(usual([["SET taxes MT", "", canton(0.007)], ["SET taxes tous les clients sauf MT", "", canton(0.014)]]), ["SET taxes tous les clients sauf MT"]);
  assert.deepEqual(usual([["Taxes NR5", "Tous les clients du NR5", canton(0.01)]]), [], "a fee of level 5 alone is not for a household");
});

test("of a fee per customer group a household pays the one named like its grid tariff", () => {
  const groups: Given[] = [["Tarif ET-5 (3)", "Steuerbar", canton(0.1)], ["Tarif ET (3)", "Basis", canton(0.2)], ["Tarif GN (3)", "Gross", canton(0.3)]];
  assert.deepEqual(usual(groups, "Tarif ET (1)"), ["Tarif ET (3)"]);
  assert.deepEqual(usual([["Standard", "KMU", canton(0.1)], ["Standard", "Basis", canton(0.2)]], "Standard", "Basis"), ["Standard"]);
  assert.deepEqual(usual([["Tarif B (A)", "Grundversorgung", canton(0.0045)], ["Tarif G (A)", "Grundversorgung", canton(0.003)]]), [], "nothing tells");
});

test("a concession fee and an energy fee are both paid", () => {
  const fees: Given[] = [["Gemeindeabgabe NS", "", canton(0.01)], ["Gemeindeabgabe MS", "", canton(0.01)], ["Energiefonds NS", "", canton(0.01)], ["Energiefonds MS", "", canton(0.01)]];
  assert.deepEqual(usual(fees), ["Gemeindeabgabe NS", "Energiefonds NS"]);
});

test("entries of one tariff are parts of the fee, two prices for the same thing are unclear", () => {
  assert.deepEqual(usual([["Taxes", "Tous", canton(0.006, "Taxe cantonale"), canton(0.00024, "Emolument")]]), ["Taxes"]);
  assert.deepEqual(usual([["Abgaben", "", canton(0.005), canton(0.003)]]), []);
  assert.deepEqual(usual([["Abgaben", "", canton(0.005), canton(0.005)]]), ["Abgaben"], "a repetition");
});

test("a fee for second meters or large customers is not for a household", () => {
  assert.deepEqual(usual([["Konzession für Zweitzähler", "", canton(0.01)]]), []);
  assert.deepEqual(usual([["Abgaben", "A", canton(0.0016, "bis 500 MWh")], ["Abgaben", "B", canton(0, "ab 500 MWh")]]).length, 1);
  assert.deepEqual(usual([["Abgaben bis 100'000 kWh", "", canton(0.0149)], ["Abgaben ab 100'000 kWh", "", canton(0.009)]]), ["Abgaben bis 100'000 kWh"]);
});

function tariffs(): Tariff[] {
  return assignIds([
    tariff("electricity", "Energie", "Haushalt", { standardBasegroup: true }),
    tariff("grid", "Netz", "Haushalt", { standardBasegroup: true, customerVoltageLevel: 7 }),
    tariff("metering", "Messung indirekt"), tariff("metering", "Messung direkt"),
    fee(["Konzession NE5", "", canton(0.02)]), fee(["Konzession NE7", "", canton(0.01)]),
  ] as unknown as Tariff[]);
}

test("the standard product names the tariffs and what was read from the names", () => {
  assert.deepEqual(publishedProducts(tariffs()), { issues: [], products: [{
    id: "standard", name: "Energie + Netz", basis: "standardBasegroup", electricity: "electricity-energie", grid: "grid-netz-ne7",
    metering: "metering-messung-direkt", regionalFees: ["regional-fees-konzession-ne7"], derived: ["metering", "regionalFees"],
  }] });
  assert.deepEqual(publishedProducts([]).products, []);
  // Without a standard tariff there is no product, unless the curation names one.
  const unmarked = tariffs().map((t) => ({ ...t, standardBasegroup: false }));
  assert.deepEqual(publishedProducts(unmarked).products, []);
  const curated = publishedProducts(unmarked, [{ id: "standard", electricity: "electricity-energie", grid: "grid-netz-ne7", metering: "metering-messung-indirekt" }]);
  assert.deepEqual([curated.products[0].basis, curated.products[0].metering, curated.products[0].derived], ["curation", "metering-messung-indirekt", ["regionalFees"]]);
});

test("a website computes a product with every metering tariff as a choice and the other fees as optional", () => {
  const all = tariffs();
  const document = { tariffs: all, products: publishedProducts(all).products };
  const [product, ...others] = supplyProducts(document);
  assert.deepEqual(others, []);
  assert.deepEqual([product.id, product.default, product.components.metering], ["standard", true,
    { basis: "choice", options: ["metering-messung-indirekt", "metering-messung-direkt"], usual: "metering-messung-direkt" }]);
  const { regionalFees } = productYear(product, all);
  assert.deepEqual(regionalFees.cantons[0].entries.map((e) => [e.name, e.optional ?? false]), [["Konzession NE5", true], ["Konzession NE7", false]]);
});
