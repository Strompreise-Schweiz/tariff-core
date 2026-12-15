# File layout and formats

Every utility has the same layout, in the root of its own repo or in `utilities/<slug>/` of the hub
repo `strompreise-schweiz.github.io`. The principle: **what the utility publishes is stored unchanged,
and everything published here is built from it plus the corrections of a person.**

```text
config/source.json                          where the data comes from                   person
curation/<year>.json                        corrections and products, with reasons         person

data/sources/<name>.json                    yearly file of the utility, unchanged       fetch.ts
data/sources/days/<id>/<year>/<date>.json   response of a day price API, unchanged      fetch.ts
data/sources/days/<id>/publications.json    when each version of a day was stored       fetch.ts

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

Start with `products` in `data/tariffs/<year>.json`: `standard` names the tariffs of a household in the basic supply.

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
| `products` | Which tariffs a customer has together | Dynamic energy + dynamic grid |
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

The product `standard` needs no entry: `build.ts` makes it from the one electricity and the one grid tariff
the utility marks with `standardBasegroup`. If the utility marks none or several, there is no such product, and
`checks.json` says so (`no_standard_tariff`). Then an entry `standard` names the two tariffs. An entry
`standard` changes the automatic product field by field, so it can also only exclude a fee.

Every other entry is a product of its own, such as a dynamic one or one per grid cluster. Only tariff ids:

```jsonc
"products": [
  {
    "id": "standard",
    "excludeRegionalFees": ["regional-fees-...-a78bd5"],   // fees for second meters
    "note": "A household has one meter."
  },
  {
    "id": "dynamisch-400d-cluster-1",
    "name": "EKZ Energie Dynamisch + EKZ Netz 400D Cluster 1",
    "electricity": "electricity-ekz-energie-dynamisch",
    "grid": "grid-ekz-netz-400d-cluster-1-...-ne7",
    "selection": { "kind": "grid-cluster", "value": "1", "howToFind": "Shown in myEKZ." },
    "sourceUrl": "https://..."
  }
]
```

`metering` and `regionalFees` are optional: absent, they are read from the names of the tariffs.
`excludeRegionalFees` leaves fees out that its customers do not pay, such as a fee above 500 MWh a year
or for second meters. An id also covers the tariffs numbered after it (`-2`, `-3`, …): tariffs of the
same name, customer group, url and comment get one id with a number each, such as a concession fee
published as one tariff per group of municipalities.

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
  "products": [{                    // ADDED: which tariffs a customer has together, see below
    "id": "standard",
    "name": "EKZ Energie Erneuerbar + EKZ Netz 400ST",
    "basis": "standardBasegroup",   // marked by the utility; curation: chosen by a person
    "electricity": "electricity-ekz-energie-erneuerbar",
    "grid": "grid-ekz-netz-400st-...-ne7",
    "metering": "metering-messung-direkt-netzebene-7",
    "regionalFees": ["regional-fees-...-94a342"],
    "derived": ["metering", "regionalFees"]   // read from the names, nobody stated them
  }],
  "_meta": {                        // ADDED: how the file was built
    "schemaVersion": "7.0",         // format of this project
    "vseVersion": "1.0.1",          // VSE definition the file follows
    "generator": { "name": "tariff-core", "version": "12.0.0", "url": "..." },
    "year": 2026,
    "pricesExcludeVat": true,
    "source": [{ "name": "ekz-all", "url": "...", "sha256": "..." }],
    "repairs": [...],               // automatic repairs of deviations from the VSE format
    "corrections": [...]            // what curation/<year>.json changed, with the reasons
  }
}
```

### `products`: which tariffs a customer has together

Only ids: nothing is summed, and every tariff stays in `tariffs` as published. `standard` is the basic
supply of a household (VSE: `standardBasegroup`, by law for customers up to 50 MWh a year at low
voltage). Other products come from the curation, such as a dynamic one that a household can choose
instead. `derived` names what this project read from the names ([`products.ts`](engine/core/products.ts)). What is not known
is absent.

What a customer of a product pays: **electricity + grid + metering + every entry the tariffs in `regionalFees` have for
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
| `supplyProducts(document)` | each product in the form the two functions below use |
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

## When a utility publishes: `publications.json`

`fetch.ts` adds an entry to `data/sources/days/<id>/publications.json` each time it stores a new or
changed version of a day (schema: [`schemas/publications/v1.schema.json`](schemas/publications/v1.schema.json)).
Entries are only added, never changed. `retrieved_at` is exact to the interval of the runs;
`publication_timestamp` is what the response states, and not every utility fills it in correctly.

```jsonc
{"date":"2026-12-12","retrieved_at":"2026-12-11T09:40:00+01:00","publication_timestamp":"2025-12-18T15:00:03+01:00","intervals":96,"priced":0,"complete":false}
{"date":"2026-12-12","retrieved_at":"2026-12-11T18:00:00+01:00","publication_timestamp":"2026-12-11T17:50:33+01:00","intervals":96,"priced":96,"complete":true}
```

A day counts as published with its first complete version, at its `publication_timestamp` if that
lies between three days before the day and the retrieval (`basis: "utility"`), otherwise at
`retrieved_at` (`basis: "retrieved"`). `data/index.json` sums this up per price source in
`publications` (`engine/core/publications.ts`), over the last 30 days up to tomorrow:

```jsonc
"publications": [{
  "source": "electricity-dynamic", "name": "EKZ Energie Dynamisch",
  "tariffs": ["electricity-ekz-energie-dynamisch"],   // the dynamic tariffs it feeds
  "days": 30, "window_days": 30,
  "usual_lead_minutes": 370,     // median: 17:50 on the day before
  "latest_lead_minutes": -842,   // the latest in the window: 14:02 on the day itself
  "last": { "date": "2026-12-12", "published_at": "2026-12-11T17:50:33+01:00", "basis": "utility", "lead_minutes": 370 },
  "log": "https://data.strompreise-schweiz.ch/ekz/sources/days/electricity-dynamic/publications.json"
}]
```

`lead_minutes` count back from the start of the day in Swiss time. The log begins with version 11.1.0
of the engine; days before that are not in it.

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
    "products": [...],              // as in the yearly file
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
current day prices of every utility and shows them in one table, starting with the product standard.
