# Decisions

## Published files are VSE files with additions

The FAQ of the VSE makes the OpenAPI definition binding. OpenAPI objects allow additional fields, so
`id`, `products` and `_meta` do not break a VSE consumer. An own format would have made this project
incompatible with the tools that utilities and energy management systems already use.

## Sources are stored unchanged, everything else is built

Every utility has four places: where the data comes from (`config/source.json`), what a person
changes (`curation/<year>.json`), what is wrong (`data/checks.json`) and what is published (`data/`).

`fetch.ts` only downloads, into `data/sources/`, byte for byte. `build.ts` makes every published file
from there and from `curation/`, offline. So a published file can always be traced back to a stored
source plus a correction with a reason, and a new correction also applies to days already published.
There is no "static" and "dynamic" pipeline any more: the VSE forms `constant`, `multilevel` and
`dynamic` all live in the yearly file, and only the prices of `dynamic` come from an API.

The previous layout of version 3 (`data/static/raw/`, `data/dynamic/<id>/{raw,vse,normalized}/`,
`status.json`, `vse-conformance.json`, `<year>.report.json`) was replaced without compatibility, at the
start of the project. The UTC copy `normalized/` was dropped: it held nothing the day files do not.

## Day prices are an addition to the yearly file

Until November 2026 the day prices were a format of their own, `data/prices/<id>/`, named after the
API. But a dynamic tariff is a tariff of the yearly file, with its base price and everything else, and
the day prices are only the values the yearly file cannot hold. So they now sit next to the yearly
file of their year, under the id of the tariff:

```text
data/sources/<name>.json                   the yearly file of the utility
data/sources/days/<id>/<year>/<date>.json  what the API of the utility sent, by API

data/tariffs/2026.json                     all tariffs of 2026, corrected
data/tariffs/2026/<tariff>/<date>.json     the days of the dynamic tariff <tariff> in 2026.json
data/tariffs/current/<tariff>.json         today and tomorrow
```

The stored responses stay named after the API, because `fetch.ts` only downloads and does not know
the tariff ids, which `build.ts` makes from the yearly file. `build.ts` links the two through
`prices.dynamic.url`. If several tariffs of a year use one API, each gets the days. A day of a year
whose yearly file has no tariff with that API is not published: it stays in `data/sources/` and
`checks.json` lists it under `withoutTariff`. An API that is no tariff of its own, such as the EKZ sum
`integrated_400D`, is stored but not published; `composeDay` computes `integrated` itself.

The published tariff points `prices.dynamic.url` to `tariffs/current/<tariff>.json` and keeps the URL
of the utility in `sourceUrl`. The day files have no query parameters: GitHub Pages serves files and
ignores a query string. A consumer who needs a past day takes `<year>/<tariff>/<date>.json`.

The change was made without compatibility, because nothing was in production. The EKZ archive
`legacy-default` (August to November 2026, fetched without `tariff_name`, so not a dynamic tariff) was
deleted with it. From now on, stored responses are not deleted.

## The files say which tariffs belong together, a program adds them up

Until version 9 every product had files of its own in `data/products/`, with every component and the
total. That was a second format next to VSE, and still not the price of a customer: the metering tariff
and the fees depend on the connection and the location. Version 10 removed these files.

Version 11 also removed the components, the `basis` per component and the metering options from the
yearly file: too much next to a VSE file, and hard to explain. Only ids are left: per product its
electricity, grid and metering tariff and its regional fees. The product `standard` comes from
`standardBasegroup`, the others, such as a dynamic one, from the curation. The functions that add up are
in `engine/core/`, for everyone to use.

Version 11 called this list `customerGroups`, after the basic customer group of VSE. Version 12 calls it
`products`: the same household can have the basic supply or choose the dynamic tariff, so an entry is
something a customer has, not a group of customers. The engine and the website said product already.

`standardBasegroup` is the tariff of the basic customer group, by law the customers up to 50 MWh a year
at low voltage. Customers from 50 to 100 MWh often have tariffs of their own, but VSE has no field for
them and `customerType` is free text, so such a product exists only where a person curated it with a
source. From 100 MWh a customer may choose the supplier and usually has an individual offer.

Most utilities have more than one metering tariff. A household usually has one of them: direct metering
at network level 7. The product names it in `metering`; a website lets the customer change it.

## Regional fees are listed by location, not in the total

VSE has `cantonalTaxes` and `municipalityTaxes` in `regional_fees` tariffs: a list of cantons and a list
of municipalities, each with a price per kWh and per month. A customer pays the entry of their canton
and the entry of their municipality. A product does not know where the customer lives, so the total of `productYear`
holds only electricity, grid and metering, and its `regionalFees` lists the fees per
canton and per municipality. A website lets the visitor choose canton and municipality and adds both
entries. For a dynamic tariff they are a fixed amount added to every quarter hour.

Earlier, a fee without municipalities was put in the total as "a fee for everybody". That does not
hold: BKW lists the energy fee of the canton of Jura under `JU`, paid only in the Jura. EKZ lists its
promotion fee of 0.16 Rp./kWh under `ZH`, and has no cantonal fee for Menzingen (ZG). The data cannot
tell more than this, so the data lists what the utility reports, and the visitor chooses. If a
utility charges a fee elsewhere too, its file must say so: the curation does not move fees.

The data also cannot tell whether two entries for the same location add up or are variants: EKZ
publishes two tariffs named "Gemeinde- und Kantonalabgaben" for `ZH`, one of 0.16 Rp./kWh up to
500 MWh a year and one of CHF 66.67 per month above. BKW lists a concession fee and a concession fee
for second meters under the same name, and in the Jura a concession fee and an energy fee under
different names. VSE has no field for this: `standardBasegroup` is false for regional fees,
`customerType` is free text. So nothing is summed and nothing is left out: each location lists one
entry per tariff, as published. Entries with different names are different fees, entries with the
same name usually variants of one fee, and a note names them. The curation only says, with
`excludeRegionalFees`, which tariffs a household in the basic supply does not pay, such as
the EKZ fee above 500 MWh or the BKW fees for second meters, which BKW publishes under the name of
the concession fee and under a name of their own. A website does not preselect them, and the visitor
may choose them. The name alone cannot tell this: a fee for second meters with its own name is not a
fee that adds up for a household with one meter.

An earlier version summed the entries per location, left variants out with a selection by id or
name, and moved fees to the whole supply area with `everywhere`. A selection by name kept the BKW fee
for second meters, so it was added to the fee of 20 municipalities. Listing the entries as published
avoids such decisions in the data.

## A product says which fees its customers pay

Until 8.2.0 a website had to guess: entries with different names add up, entries with the same name are
variants. Both are wrong for many utilities. Nidwalden publishes its concession fee as three tariffs, for
NE3, NE5 and NE7, so three fees were added instead of one. Romande Energie publishes a cantonal tax and a
cantonal charge in one tariff: by that rule only one of the two would count.

A tariff is a price list for a group of customers. So the question is which tariffs a household has, and
then every entry of those tariffs counts. The names answer it for almost every location: network level,
building site or street lighting, the name or customer group of the standard grid tariff. A fee for energy
policy (Energiefonds, Klimarappen) is paid next to the concession fee. Where the names do not tell, no
fee is named and the customer is asked: no price is better than a wrong one.

It is a list of ids in the yearly file, not a sum, so the file stays a VSE file and the choice stays visible.

## A day of a product is composed in quarter hours

A customer of a dynamic tariff pays more than the dynamic part: a base price, metering, fees, perhaps a
fixed energy price. `composeDay` puts all of it into one day. Quarter hours, because smart meters measure
in quarter hours (HDN 5.3), and an hourly value is four equal quarter-hour values.

## A day without prices per kWh is incomplete

On 2026-11-14 the EKZ API answered with 96 intervals that had only the monthly base `CHF_m` and no price
per kWh, before it published the day. The old check counted intervals and called it complete. Now
every interval must have a price per kWh.

## The product standard comes from the utility

Nobody can put together the basic supply of 600 utilities by hand, and it is not this project's
decision: the utility knows what a household gets without choosing. So `build.ts` makes the product
`standard` from the electricity and grid tariff marked with `standardBasegroup`. If the utility marks
none or several, there is no such product, the tariffs are published all the same, and the issue is for the
utility; until it is fixed, an entry `standard` in the curation can name the tariffs. VSE does not say
which metering tariff belongs to it, so the product names the usual one and says that it is `derived`.

Without metering a website shows a price that is too low by about CHF 5 to 7 a month. A household
almost always has direct metering; transformer metering is for large connections, at some utilities
from 80 A. So `metering` names that tariff when the names tell. It is a hint to preselect: the utility
does not state it.

A broken standard tariff is left out like any other. It costs the product, not the year.

## The open data has no mark "verified"

Until version 8 a product was `verified` when no component was `suggested`. That said where the choice
came from, not that anybody had compared the prices, and a utility with its own repo could set it
itself. The field is gone. `basis` and `derived` say where a choice comes from.

## Issues have an owner and are translated by the consumer

`checks.json` lists what the checks find. Some of it only the utility can fix, some only this project,
and some is for information. A website that shows all of it would blame a utility for things it cannot
change, so each issue has an `owner`. The text is not translated here: a better wording would need a
rebuild of every utility. Issues carry `code` and `params`, and the website writes the sentence.

## Other products are curated, not derived

The VSE format has no link between `electricity`, `grid`, `metering` and `regional_fees`. EKZ confirmed
in January 2026 that the assignment follows from the tariff type, and that the base price belongs to
energy and not to the grid. This does not decide which of several grid tariffs goes with which energy
tariff. `tariffName` is not unique either: EKZ repeats names across voltage levels. So a product other
than `standard` is written by a person who checked the price sheet, with `sourceUrl`.

## Clusters are parallel tariffs

EKZ splits its dynamic grid tariff into four clusters from 2027. A cluster groups transformer stations with
a similar load pattern. It is not a region: EKZ names no municipalities, assigns customers per tariff year,
and shows the assignment in myEKZ. So this project cannot derive a cluster from an address.

Each cluster is therefore one tariff with its own `id` and stable URL, and one product with a `selection`
field saying how a customer finds out which applies. The price sources carry `valid_from` and `valid_to`
in `config/source.json`, because the tariff names can change at the turn of the year. Other utilities with local
differentiation (HDN 5.5) work the same way. If a utility publishes a mapping one day, it fits in `selection`.

## One repo for everything shared

`tariff-core` holds schemas, validation, engine and workflows. It replaced `supplier-data-validation`,
which has been deleted.

## Hub repo for utilities without dynamic tariffs

Most utilities will not maintain their data themselves; this project does it for them. Switzerland has
about 600 grid operators, and one repo per utility does not scale for that:

- Constant and multilevel tariffs change about once a year. A repo without commits for 60 days loses its
  scheduled workflows, so the weekly check would stop unnoticed.
- A change to the workflow files would have to be repeated in every repo.
- There would be no list of all utilities.

So a utility lives in exactly one place:

- **Own repo** if it has dynamic tariffs or maintains its data itself. Dynamic tariffs commit every day
  and grow the archive by about 70 MB per tariff and year, and an outage at one utility stays in its repo.
- **Hub repo** `strompreise-schweiz.github.io` otherwise, in `utilities/<slug>/` with the same layout as
  an own repo. One workflow run covers all of them, and corrections arrive as pull requests.

The engine accepts both: run from a repo root it processes either the one utility or every folder
under `utilities/`. `validate.ts` rejects enabled price sources in the hub and a folder name that
differs from `slug`. A utility is never split between both places.

## Own domain through GitHub Pages

URLs on `raw.githubusercontent.com` contain the repo name, so moving a utility between the hub and an
own repo would break every consumer. The hub repo is therefore the organization site of GitHub Pages
and carries the own domain `data.strompreise-schweiz.ch`. Org repos are project sites, which GitHub
serves under the same domain at `/<repo>/`. `build-site.ts` gives both the same layout:

```text
https://data.strompreise-schweiz.ch/index.json            every utility
https://data.strompreise-schweiz.ch/<slug>/index.json     one utility, hub or own repo
```

Moving a utility means removing its hub folder and enabling Pages in its repo, or the reverse.
No URL changes. A Pages site is limited to 1 GB, so it serves the day files of the current year
only. Older years stay in git and on `raw.githubusercontent.com`.

## Repository names

Utility repos and hub folders use the name of the company, shortened where the short form is the
established name (`ekz`, `bkw`, `groupe-e`, `elektrizitaetswerk-wangen`). Infrastructure repos start with
`tariff-` or `utility-`. These names are part of the public URLs, so they do not change once consumers use them.

## TypeScript on Node.js for the whole engine

Until November 2026 the engine was Python. It moved to TypeScript so that the same validation runs in
the workflows, locally and in the browser, for example on a website that checks a file before upload.
A website in JavaScript would otherwise need a second implementation of the semantic checks (time
coverage, product references), and two implementations drift apart. The rest of the engine moved too,
so the project has one language and one toolchain.

- Node.js 26 runs the `.ts` files directly, without a build step. The version is pinned in `.nvmrc`,
  the major version Vercel uses by default.
- `engine/core/` uses no Node APIs. Swiss time comes from `Intl`, which every browser has, and the
  short hash in tariff ids is FNV-1a, because Web Crypto has no synchronous hash.
- Dependencies stay few: `ajv` and `ajv-formats` for JSON Schema. `fetch.ts` and the site build need
  no packages.
- Nothing was in production yet, so the move did not keep Python's quirks. Run on copies of all
  repos, the new engine produced the same tariff data, products and issue codes. Ids of tariffs that
  share a name got a new hash suffix, and messages are worded differently.

## Swiss local time with offset for publishing

The VSE format uses Swiss local time. That is fine, because with an offset every timestamp identifies
exactly one instant: `2026-10-25T02:30:00+02:00` and `2026-10-25T02:30:00+01:00` are one hour apart.
It also fits how the data is used: tariff days, invoices and price sheets follow the Swiss calendar.

- Day prices: Swiss local time with mandatory offset (`tariffs/<year>/`, `tariffs/current/`).
- Time windows of the yearly file such as "07:00 to 20:00": wall-clock time without offset. High tariff starts at 07:00
  in summer and winter. Converting these to UTC would be wrong.

Local time without an offset is rejected, because the hour from 02:00 to 03:00 exists twice in October.

The risk lies in the handling of clock changes. On 2026-10-25, a 25-hour day, EKZ and BKW both delivered
96 intervals instead of 100. The last hour is missing. Such days are now flagged as incomplete.

## Source omissions are reported, not filled

EKZ omits the voltage level on electricity, metering and fee tariffs for 2027, although the OpenAPI requires it.
Setting a level would be a guess, so the field stays absent and a warning appears in `checks.json`. Here the
published file is less strict than the OpenAPI, and strict VSE consumers may reject those entries.

## Incomplete days are flagged, not filled

Filling gaps would produce prices the utility never published. The day is published as delivered with
`complete: false`, and the run shows a warning.

## Request a specific day

The old fetcher called the API without parameters and took whatever came back. That had two effects:

- A run delayed past midnight lost a day. All five missing EKZ days (2026-08-27 to 2026-10-12) match
  BKW runs after midnight on the following date.
- EKZ answered with its standard tariff and today's date. That archive held one price per day and not
  the dynamic tariff, and was deleted in November 2026.

The fetcher now names `tariff_name` and the day, and looks back three days to close gaps.

## A broken tariff is left out, not the whole year

A tariff with an error of its own is removed from the published file and listed in `checks.json`
with its problems. The rest of the year is published. Before, one broken tariff blocked the year: at
BKW in November 2026, a municipality number `#N/A` in 9 of about 1000 tariffs kept all of them back.

Errors of the document as a whole still block it, because they make every tariff doubtful: a wrong
operator number, ids that are not unique, a correction that no longer matches, or a curated product
that needs a left-out tariff. A year in which every tariff has an error is blocked too, so no empty
file replaces a good one. The status page shows how many tariffs were left out.

## ElCom number next to the VSE identifier

The VSE identifier names who publishes a tariff file. The ElCom number names the grid operator, and the
official tariff data of ElCom on LINDAS uses it as key. One operator can have several VSE identifiers.
Config and indexes therefore carry `elcom_id` in addition to `vse_id`.
It is optional in `config/source.json` and `null` in the indexes if not known.

## Versions and tags

`package.json` counts the versions; a breaking change of the published files or of `engine/core` is a new
major. Every version has a tag `vX.Y.Z` and a GitHub release. The major tag `vX` moves to the newest
version of that major.

Org repos and the hub call the reusable workflows with `@vX`, and the default of `engine-ref` in those
workflows is the same `vX`, so workflow and engine always match. Fixes reach every repo without a change
there; a new major reaches a repo only when it switches to the new tag, so a breaking change no longer
lands everywhere at once. The website pins an exact tag (`#vX.Y.Z`) in its `package.json`.
