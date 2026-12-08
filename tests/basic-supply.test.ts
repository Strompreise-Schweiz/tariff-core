import assert from "node:assert/strict";
import { test } from "node:test";

import { assignIds } from "../engine/core/curation.ts";
import { basicSupply, supplyProducts, usualRegionalFees, withBasicSupply } from "../engine/core/basic-supply.ts";
import { productYear } from "../engine/core/product-year.ts";
import type { RegionalTax, Tariff, TariffDocument } from "../engine/core/types.ts";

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

function document(): TariffDocument {
  const tariffs = assignIds([
    tariff("electricity", "Energie", "Haushalt", { standardBasegroup: true }),
    tariff("grid", "Netz", "Haushalt", { standardBasegroup: true, customerVoltageLevel: 7 }),
    tariff("metering", "Messung indirekt"), tariff("metering", "Messung direkt"),
    fee(["Konzession NE5", "", canton(0.02)]), fee(["Konzession NE7", "", canton(0.01)]),
  ] as unknown as Tariff[]);
  return { dsoName: "Test", dsoNumber: 10000000001, tariffs, products: [] } as unknown as TariffDocument;
}

test("basicSupply names the tariffs and who says so", () => {
  const doc = document();
  assert.deepEqual(basicSupply(doc.tariffs), {
    electricity: { tariff: "electricity-energie", from: "utility" },
    grid: { tariff: "grid-netz-ne7", from: "utility" },
    metering: { tariff: "metering-messung-direkt", from: "project" },
    regionalFees: { tariffs: ["regional-fees-konzession-ne7"], from: "project" },
  });
  assert.equal(basicSupply([]), undefined);
  // Without a standard tariff the rest is still known, but there is no product.
  const unmarked = { ...doc, tariffs: doc.tariffs.map((t) => ({ ...t, standardBasegroup: false })) };
  assert.deepEqual(Object.keys(basicSupply(unmarked.tariffs)!), ["metering", "regionalFees"]);
  assert.deepEqual(supplyProducts(withBasicSupply(unmarked)), []);
});

test("the product of a website comes from basicSupply alone", () => {
  const published = withBasicSupply(document());
  const [product, ...others] = supplyProducts(published);
  assert.deepEqual(others, []);
  assert.deepEqual(published.products, []);
  assert.deepEqual([product.id, product.components.electricity?.tariff, product.components.grid?.tariff], ["standard", "electricity-energie", "grid-netz-ne7"]);
  const { regionalFees } = productYear(product, published.tariffs);
  assert.deepEqual(regionalFees.cantons[0].entries.map((e) => [e.name, e.optional ?? false]), [["Konzession NE7", false], ["Konzession NE5", true]]
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
});
