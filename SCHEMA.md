# File layout and formats

Every utility has the same layout, in the root of its own repo or in `utilities/<slug>/` of the hub
repo `strompreise-schweiz.github.io`. The principle: **what the utility publishes is stored unchanged,
and everything published here is built from it plus the corrections of a person.**

```text
config/source.json                          where the data comes from                   person
curation/<year>.json                        corrections and products, with reasons      person

data/sources/<name>.json                    yearly file of the utility, unchanged       fetch.ts
data/sources/days/<id>/<year>/<date>.json   response of a day price API, unchanged      fetch.ts

data/tariffs/<year>.json                    yearly file, repaired and corrected         build.ts
data/tariffs/current.json                   copy of the current year, stable URL        build.ts
data/tariffs/<year>/<tariff>/<date>.json    day prices of a dynamic tariff of <year>.json  build.ts
data/tariffs/current/<tariff>.json          today + tomorrow of a dynamic tariff        build.ts

data/checks.json                            what is wrong with all of the above         build.ts
data/badges/vse-<version>.json              badges for the README                       build.ts
data/index.json                             all URLs of this utility                    build.ts
```

Two levels, each a folder:

| Folder | Holds | Changed by |
|---|---|---|
| `data/sources/` | What the utility publishes, byte for byte | nobody |
| `data/tariffs/` | The tariffs, repaired to VSE 1.0.1 and corrected. A dynamic tariff's day prices are next to the yearly file of its year, under the id of the tariff | automatic repairs, `curation/<year>.json` |

Start with `basicSupply` in `data/tariffs/<year>.json`: the tariffs of a household in the basic supply.

`<date>` is always the Swiss calendar day the prices apply to. `build.ts` works offline and is
repeatable: it rebuilds every file from `data/sources/` and `curation/`, writes only what changed and
removes day files whose stored response is gone.

The hub repo also has `repositories.json`, the list of utilities with an own repo, from which
`build-site.ts` writes the overall `index.json` of the site
(schema: [`schemas/overall-index/v1.schema.json`](schemas/overall-index/v1.schema.json)). GitHub Pages
serves each utility's `data/` folder under `https://data.strompreise-schweiz.ch/<slug>/`, with the day
files of the current year only. `data/index.json` names the utility's `repository` and `site`.

Both indexes identify a utility by `vse_id` and `elcom_id`, `null` if not known. In the overall index,
`maintained_in` is `hub` or `own_repository`.

## Three tariff forms, two formats

The VSE knows three tariff forms. All three are in the yearly file, but the prices of a dynamic tariff
are not: they are published every day by an API, in the format of HDN 2025, chapter 7.4.

| `tariffForm` | Where the prices are | Rules checked |
|---|---|---|
| `constant` | `prices.energy` with one entry, `from` = `to` = `00:00` | One price, no time restriction |
| `multilevel` | `prices.energy` with several entries | Every minute of every month and weekday has exactly one price |
| `dynamic` | `prices.dynamic.url`: the day prices in `data/tariffs/<year>/<tariff>/` | URL required |

The fixed parts of a dynamic tariff (`base`, `refundStorage`) stay in the yearly file. Its day prices
are an addition to the yearly file: `tariffs/2026/<tariff>/` holds the days of the tariff `<tariff>`
in `tariffs/2026.json`.

## Input: `config/source.json`

Schema: [`schemas/source-config/v1.schema.json`](schemas/source-config/v1.schema.json).

```jsonc
{
  "slug": "ekz", "name": "EKZ", "vse_id": "CH10153012345", "elcom_id": 486,
  "tariffs": [                      // yearly files, VSE format
    { "name": "ekz-all", "url": "https://www.ekz.ch/.../tarife_ekz.json" }
  ],
  "prices": [                       // APIs with day prices, HDN 7.4 format
    { "id": "grid-400d", "name": "EKZ Netz 400D",
      "url": "https://api.tariffs.ekz.ch/v1/tariffs?tariff_name=grid_400D_inclFees",
      "valid_to": "2026-12-31" }
  ]
}
```

A price source belongs to the dynamic tariff whose `prices.dynamic.url` in the yearly file is its
`url`. That is how `build.ts` puts the days under the tariff and points the tariff to
`tariffs/current/<tariff>.json`. A dynamic tariff without a price source keeps the URL of the utility,
with the warning `dynamic_without_prices`. Days of a year whose yearly file has no tariff with that URL
stay in `data/sources/` and are listed under `withoutTariff` in `checks.json`.

`enabled: false` stops fetching. Stored days are still published.

## Input: `curation/<year>.json`

Schema: [`schemas/curation/v1.schema.json`](schemas/curation/v1.schema.json). Everything a person
changes. Every entry needs a `reason`:

| Key | Purpose | Example |
|---|---|---|
| `overrides` | Change fields of tariffs in the yearly file | Voltage level is 0 in the source, set 7 |
| `removeTariffs` | Drop a tariff | Test tariff in the source |
| `addTariffs` | Add a missing tariff | Metering tariff is not in the file |
| `prices` | Replace components of day prices | The API has no metering, add it from the price sheet |
| `products` | Which tariffs belong together, which is the default, the options per component | Electricity + grid + metering + fees |
| `acceptIssues` | Accept a known issue | The gap is really in the utility's tariff |

```jsonc
"prices": [{
  "prices": "grid-400d",            // id in config/source.json
  "from": "2026-07-01",             // optional, within the year of the file
  "to": "2026-12-31",
  "set": { "metering": [{ "unit": "CHF_m", "value": 6.9 }] },
  "reason": "Metering tariff from the price sheet"
}]
```

A rule that no longer matches anything is an error, so outdated corrections become visible.

A component of a product is a tariff id, or an object. Without `basis`, it is derived:
`standardBasegroup` if the utility marks the tariff, `only` if it is the only one, `curated` if the
component or the product has a `sourceUrl`, else `suggested`.

The basic supply needs no entry: `build.ts` writes `basicSupply` from the one electricity and the one grid
tariff the utility marks with `standardBasegroup`. If the utility marks none or several, they are absent
and `checks.json` says so. A product with `default: true` in the curation sets `basicSupply` instead: its
name, its tariffs and the fees it marks `optional`. It is not repeated in `products` of the yearly file.

Regional fees are not a component: they depend on where the customer lives, so a product
only names the tariffs. A product always lists every `regional_fees` tariff of
its voltage level, as published: the curation does not leave fees out or move them.
`regionalFees.optional` suggests the tariffs a household in the basic supply usually does not pay,
such as a fee above 500 MWh a year or for second meters. A website does not preselect them, the
visitor may choose them. An id also covers the tariffs numbered after it (`-2`, `-3`, …): tariffs of
the same name, customer group, url and comment get one id with a number each, such as a concession fee
published as one tariff per group of municipalities.

```jsonc
"products": [{
  "id": "standard", "name": "EKZ Energie Erneuerbar + EKZ Netz 400ST", "default": true,
  "components": {
    "electricity": "electricity-ekz-energie-erneuerbar",
    "grid": "grid-ekz-netz-400st-...-ne7",
    "metering": {
      "tariff": "metering-messung-direkt-netzebene-7",
      "options": ["metering-messung-indirekt-netzebene-7", "metering-virtueller-messpunkt"],
      "howToFind": "Depends on the connection. Direct metering is the usual case for a household."
    },
  },
  "regionalFees": {                         // optional
    "optional": ["regional-fees-...-321f8a"], // a household usually does not pay it
    "sourceUrl": "https://...",
    "note": "Above 500 MWh a year a monthly fee instead of the price per kWh."
  }
}]
```

## Yearly file: `data/tariffs/<year>.json`

Schema: [`schemas/tariff-document/v1.schema.json`](schemas/tariff-document/v1.schema.json). A VSE file
(OpenAPI 1.0.1) with additions, so a program written for the VSE format can read it.

```jsonc
{
  "dsoName": "EKZ",                 // VSE 1.0.1
  "dsoNumber": 10153012345,         // VSE
  "tariffs": [{                     // VSE, unknown source fields are kept
    "id": "grid-ekz-netz-400d-ne7", // ADDED: stable key, tariffName is not unique
    "tariffName": "EKZ Netz 400D",
    "tariffType": "grid",           // electricity | grid | metering | regional_fees
    "tariffForm": "dynamic",        // constant | multilevel | dynamic
    "customerVoltageLevel": 7,
    "customerType": "...",
    "startDate": "2026-01-01",
    "endDate": "2026-12-31",
    "prices": {
      "base": { "price": 0, "priceUnit": "CHF/M" },
      "dynamic": {
        "url": "https://data.strompreise-schweiz.ch/ekz/tariffs/current/grid-ekz-netz-400d-ne7.json",
        "sourceUrl": "https://api.tariffs.ekz.ch/v1/tariffs?tariff_name=grid_400D_inclFees"  // ADDED
      }
    }
  }],
  "basicSupply": {                  // ADDED: what a household in the basic supply has, see below
    "name": "EKZ Energie Erneuerbar + EKZ Netz 400ST",              // only if the curation has one
    "electricity": { "tariff": "electricity-...", "from": "utility" },
    "grid": { "tariff": "grid-...", "from": "utility" },
    "metering": { "tariff": "metering-...", "from": "project" },
    "regionalFees": { "tariffs": ["regional-fees-..."], "from": "project" }
  },
  "products": [{                    // ADDED: products besides the basic supply, such as dynamic ones
    "id": "energie-dynamisch-netz-400d",
    "name": "EKZ Energie Dynamisch + Netz 400D",
    "selection": {                  // optional: the customer must belong to this group
      "kind": "grid-cluster", "value": "1", "howToFind": "Shown in myEKZ"
    },
    "components": {                 // each with where its choice comes from, see below
      "electricity": { "tariff": "electricity-...", "basis": "standardBasegroup" },
      "grid": { "tariff": "grid-...", "basis": "only" },
      "metering": { "tariff": "metering-...", "basis": "suggested", "options": ["metering-..."] }
    },
    "regionalFees": { "tariffs": ["regional-fees-..."], "optional": ["regional-fees-..."] }  // ids, not in the total
  }],
  "_meta": {                        // ADDED: how the file was built
    "schemaVersion": "5.0",         // format of this project
    "vseVersion": "1.0.1",          // VSE definition the file follows
    "generator": { "name": "tariff-core", "version": "8.0.0", "url": "..." },
    "year": 2026,
    "pricesExcludeVat": true,
    "source": [{ "name": "ekz-all", "url": "...", "sha256": "..." }],
    "repairs": [...],               // automatic repairs of deviations from the VSE format
    "corrections": [...]            // what curation/<year>.json changed, with the reasons
  }
}
```

### `basicSupply`: which tariffs a household has

Only ids: nothing is summed, and every tariff stays in `tariffs` as published. `from` says who states it:
`utility` is `standardBasegroup`, `project` is this project, from the curation or read from the names
([`basic-supply.ts`](engine/core/basic-supply.ts)). What is not known is absent.

What a household pays: **electricity + grid + metering + every entry the tariffs in `regionalFees` have for
its canton and its municipality.** An entry that is repeated exactly counts once.

- `metering` is the usual case, direct metering. The connection decides, so let the customer change it.
- `regionalFees` leaves out the fees of other network levels and customer groups. It can hold two tariffs
  for one location, such as a concession fee and an energy fund: both are paid. Several entries of one
  tariff for one location, such as a cantonal tax and a cantonal charge, are parts of the fee and add up.
- A location that has fees, but none of these tariffs, is unclear: ask the customer, do not add anything.

The issues of the year are in `data/checks.json`, not in the file.

Several parallel variants of a tariff, such as EKZ grid clusters, are separate tariffs and products. See `docs/decisions.md`.

The `from` and `to` values are Swiss wall-clock time and do not change at a clock change.

### Making a price from it

Nothing in the published files is summed. [`engine/core/`](engine/core/) has the functions, without Node APIs:

| Function | Gives |
|---|---|
| `supplyProducts(document)` | the basic supply as the product `standard`, then the entries of `products` |
| `productYear(product, tariffs)` | its monthly prices, its prices per kWh in one set of time windows, its metering options, and the fees by canton and municipality |
| `composeDay(day, product, tariffs, dayPrices)` | a day of a product with a dynamic tariff, every component per quarter hour |

- `basis` of a component says where its choice comes from: `standardBasegroup` (marked by the utility),
  `only` (the only tariff of its type for the voltage level), `curated` (checked by a person, with
  `sourceUrl`), `suggested` (not checked) or `choice` (the customer has one of `options`, `usual` is the hint).
- The total holds electricity, grid and metering. The fees depend on the location: add every entry of
  the canton and the municipality that is not `optional`.
- `capped` marks a fee whose comment states a cap, which VSE cannot express: the price per kWh applies
  only up to it. `implausible` marks a fee above 0.10 CHF/kWh, probably a yearly amount in the wrong
  field: do not add it.
- `municipalityNumber` is as in the source. VSE 1.0.0 asks for the historical number of the BFS
  (5 digits), VSE 1.0.1 for "the number according to the BFS" from 1 to 99999. EKZ and BKW use 5-digit
  numbers, such as 12389 for Menzingen. The historicized register gives the current number.
- `composeDay` takes what the API sends, and from the yearly file only the units the API does not send.
  EKZ sends the monthly base in the API, so it is not counted twice. `integrated` is the sum of the
  prices per kWh of electricity and grid, as in HDN.

## Day prices: `data/tariffs/<year>/<tariff>/`

Schema: [`schemas/price-day/v1.schema.json`](schemas/price-day/v1.schema.json). The format of HDN 2025,
chapter 7.4, one file per Swiss calendar day, without query parameters. Always in quarter hours: an
hourly value of the API becomes four equal quarter-hour values (HDN 5.3).

What the API of a dynamic tariff sends, with the corrections of
`curation/<year>.json` applied. `prices.dynamic.url` of the tariff points to
`tariffs/current/<tariff>.json`. If several tariffs use the same API, each gets the days. An API in
version 2 of the SmartGridready template is [converted](schemas/smartgridready/README.md) to the HDN format.

```jsonc
{
  "publication_timestamp": "2026-11-12T17:49:53+01:00",
  "_meta": {
    "tariff": "electricity-ekz-energie-dynamisch",
    "date": "2026-11-13",
    "complete": true,               // every quarter hour has a price per kWh
    "tariffs": "tariffs/2026.json",
    "source": { "prices": "electricity-dynamic", "file": "sources/days/..." },
    "corrections": []               // from curation/<year>.json
  },
  "prices": [{
    "start_timestamp": "2026-11-13T00:00:00+01:00",
    "end_timestamp": "2026-11-13T00:15:00+01:00",
    "electricity": [{ "unit": "CHF_m", "value": 3 }, { "unit": "CHF_kWh", "value": 0.12328 }]
  }]
}
```

Rules for consumers:

- Parse the offset. Never compare timestamps as text across a clock change.
- A day has 92 quarter hours in March, 96 normally and 100 in October.
- Check `_meta.complete`. Incomplete days are published as delivered and never filled in.
- Prices can be negative. Prices exclude VAT.
- Missing components are absent, not zero.

`tariffs/current/<tariff>.json` holds today and, once published, tomorrow. `_meta.days[]` says which days it holds and
whether each is complete.

## Checks: `data/checks.json` and `/status.html`

Everything that is wrong, in one place, written by `build.ts` without timestamps:

```jsonc
{
  "summary": { "errors": 0, "warnings": 10, "accepted": 0, "incompleteDays": 1 },
  "sources": {
    "tariffs": [{ "name": "ekz-all", "url": "...", "sha256": "...",
                  "vse": { "1.0.0": {...}, "1.0.1": {...} } }],   // the file of the utility vs. VSE
    "days": [{ "id": "grid-400d", "url": "...", "enabled": true, "days": 6, "first": "...", "last": "...",
               // the stored responses vs. the template of SmartGridready
               "smartgridready": { "v1": { "valid": 6, "invalid": 0, "latest": {...} }, "v2": {...} } }]
  },
  "tariffs": [{                     // one entry per year
    "year": 2026,
    "published": true,              // false: errors, the previous file stays online
    "online": true,
    "repairs": [...],
    "issues": [...],                // errors, warnings, accepted issues with their codes
    "excluded": [...],              // tariffs left out because of errors of their own
    "basicSupply": {...},           // as in the yearly file
    "vse": {...}                    // the published file vs. VSE
  }],
  "days": [{ "id": "electricity-dynamic",
             "tariffs": ["2026/electricity-ekz-energie-dynamisch"],   // where the days are published
             "days": 7,
             "incomplete": [{ "date": "2026-11-14", "issues": ["96 of 96 intervals have no price per kWh"] }],
             "notes": [],                                             // what was changed while reading
             "withoutTariff": [] }]                                   // days of a year without such a tariff
}
```

The VSE results group the errors by rule and path, with array indices as `*`, and list the ten most
frequent groups. The `smartgridready` results count the stored responses that follow each version of the
[template](schemas/smartgridready/) and show the result of the latest one. Both are information only and
do not block anything. `data/badges/vse-<version>.json` holds
the result for the files of the utility in the [shields.io endpoint format](https://shields.io/badges/endpoint-badge).

Issues that block a year are listed in [`engine/core/rules.ts`](engine/core/rules.ts). An error of a
single tariff does not block the year: the tariff is left out and listed under `excluded`, for example
a municipality number `#N/A`. Errors of the document as a whole block it, as does a year in which every
tariff has an error.

Each issue says who has to act, so a website shows a utility only what the utility can fix. `params`
holds the values of the message: a website translates by `code` and `params`, `message` is English.

```jsonc
{ "severity": "warning", "code": "implausible_regional_fee", "owner": "utility",
  "tariff": "regional-fees-...", "tariffName": "Konzessionsabgabe",
  "params": { "place": "Adelboden (15137)", "price": 1 }, "message": "Adelboden (15137): 1 CHF/kWh, ..." }
```

| `owner` | Meaning |
|---|---|
| `utility` | wrong or missing in the file of the utility |
| `project` | curation, configuration or files of this project |
| `none` | nothing to fix, for information |

The owner of each code is in [`engine/core/issues.ts`](engine/core/issues.ts). Every entry of `excluded`
is for the utility, with the same information in its `issues`.

Warnings on the standard tariff and on regional fees:

| Code | When |
|---|---|
| `implausible_regional_fee` | a cantonal or municipal fee above 0.10 CHF/kWh: fees are 0 to about 0.08 CHF/kWh. One per tariff |
| `no_standard_tariff`, `several_standard_tariffs` | no or more than one electricity or grid tariff has `standardBasegroup` |
| `standard_tariffs_do_not_fit` | the standard electricity and grid tariff have different voltage levels |
| `duplicate_regional_fee` | the same fee twice for one location, level and customer group |
| `ambiguous_regional_fee` | as above, but with different prices: nothing tells which one applies |
| `capped_regional_fee` | comments that state a cap, which VSE cannot express. Once per year, with examples |

The hub site serves [`/status.html`](site/status.html), which reads the `checks.json` and the
current day prices of every utility and shows them in one table, starting with the basic supply.
