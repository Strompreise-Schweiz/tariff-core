# Notes on the VSE documents

Own summary. The OpenAPI definitions are in [`schemas/vse/`](../schemas/vse/), with a table of what
changed between versions. The PDF documents are not redistributed here.

## Sources

| Document | Content |
|---|---|
| OpenAPI definition 1.0.0 and 1.0.1, [strom.ch/api-tariff-definition](https://www.strom.ch/api-tariff-definition), copies in [`schemas/vse/`](../schemas/vse/) | Static tariffs, **binding** |
| NNMV 2025, annex 10 and chapter 7.3 | Static tariffs, example is illustrative only |
| FAQ machine-readable tariffs (2025) | Interpretations, states that OpenAPI is binding |
| HDN 2025, chapter 7 | Dynamic tariffs: API format and query parameters |
| SmartGridready template for day price APIs, v1 (2026) and v2 (2027), copies in [`schemas/smartgridready/`](../schemas/smartgridready/) | HDN chapter 7 as OpenAPI definition. Not published by the VSE |
| HDN annexes 1 to 3 | Examples: Groupe E Vario, Swisspower, AEM |

## Legal background

Art. 7b StromVV: utilities publish network, electricity and fee tariffs by 31 August at a single
free address, machine-readable. Publishing on an API is voluntary for dynamic tariffs (HDN 7.6).
There is no legal requirement for a machine-readable electricity label (EKZ, January 2026).

## Which years a yearly file holds

The file of a utility should hold two tariff years. It changes once a year, when the utility publishes
the next year by 31 August:

| Period | Years in the file |
|---|---|
| September 2026 to August 2027 | 2026 and 2027 |
| September 2027 to August 2028 | 2027 and 2028 |

So the current calendar year is always in the file. From September to December the other year is the
next one, from January to August the previous one. VSE does not define this. EKZ, BKW and Schmerikon
follow it in December 2026. A file with one year only is accepted.

`build.ts` sorts the tariffs by the year of `startDate`, one `data/tariffs/<year>.json` each.
`current.json` follows the calendar year, so it changes on 1 January and not in August. A year that is
no longer in the source stays online as last built. It is not built again: a later change to its
`curation/<year>.json` has no effect on `data/tariffs/<year>.json`.

## Differences between documents and real files

| Topic | OpenAPI | NNMV annex 10 | Seen in real files | Handling |
|---|---|---|---|---|
| Date | `2026-01-01` | `01.01.2026` | ISO at EKZ | Repaired |
| Operator | Top level | Per tariff | Top level at EKZ | Repaired |
| Base price | Object with unit | Number | Object at EKZ | Repaired |
| Energy | `prices.energy` | Nested `prices`, sometimes `prices.grid` | Direct list at EKZ | Repaired |
| Day | `weekdays` | `day: "*"` | `weekdays` at EKZ | Repaired |
| Sunday | `So`, `Su` from 1.0.1 | `su` | `Su` at EKZ | Written as `Su` (1.0.1) |
| End of day | `00:00` (FAQ), `23:59` from 1.0.1 | `00:00` | `23:59` at EKZ | Written as `23:59` (1.0.1), `24:00` and `00:00` converted |
| End of a window | Same time as the next `from` | `07:00` | Last minute (`06:59`, then `07:00`) or late start (`20:00`, then `20:01`) at about 50 utilities | Gap of one minute closed at the quarter hour |
| Encoding | JSON is UTF-8 | | UTF-16 at Evolon, Jungfraubahn and Saas-Almagell | Read, but not VSE conformant |
| `prices.dynamic.url` | URI | | Without `https://` at AEW and CKW | Scheme added |
| Window across midnight | Allowed | `21:00` to `07:00` | At BKW | Split in two, 1.0.1 requires `from` < `to` |
| Refund | `prices.refundStorage` positive | `tariffType: refund` negative | `refundStorage` at EKZ | Repaired |
| Type | Enum | `" regional_fees "` with spaces | | Repaired |
| Voltage level | 2 to 7 | 2 to 7 | 0 at EW Uznach | Blocked, needs curation |
| End date | Date | Date | 2099 at EW Uznach | Blocked, needs curation |
| Prices vs PDF | | | HT/NT in JSON, single rate in PDF at EW Uznach | Only a person can see this |
| Several years | Not addressed | One document per utility | 2026 and 2027 in one file at EKZ | Split by year |
| Municipality no. | 1.0.0: historical BFS number, 5 digits; 1.0.1: BFS number, 1 to 99999 | `352` | 5 digits at EKZ (`12389` Menzingen) and BKW (from 15000), as in 1.0.0 | Any positive integer allowed, kept as published |
| Extra fields | Allowed | | `standardBasegroup`, `url` at EKZ | Kept |
| Voltage level missing | Required, from 1.0.1 for `grid` only | | Absent on 10 of 22 EKZ tariffs for 2027 (electricity, metering, fees) | Error for `grid`, otherwise allowed, never invented |
| Same name | "Should be unique" | Repeated across types | Repeated at EKZ | Own `id` |
| Cantonal fee | `cantonName`: the canton the tariff applies to | | Jura energy fee under `JU` at BKW (Jura only); EKZ promotion fee under `ZH` (all EKZ customers, per its price sheet) | Listed by canton, the visitor chooses |
| Variants of a fee | Not addressed, `standardBasegroup` false for fees | | Three EKZ tariffs "Gemeinde- und Kantonalabgaben", one only above 500 MWh | Summed per location with a note, curation leaves variants out |

## Dynamic tariffs

- Query: `base_url?tariff_type=&tariff_name=&start_timestamp=&end_timestamp=`. Any time zone is allowed.
- Without `tariff_name`, the standard tariff for the base customer group is returned, without
  timestamps the current day (HDN 7.4.1). At EKZ the archive shows this behaviour.
- Recommended: published between 12:00 and about 18:00 on the day before, in 15-minute or hourly values (HDN 5.3).
- Seen: Groupe E from 17:00, Swisspower by 16:00, EKZ from 18:00.
- Types (table 3): `electricity`, `feed_in`, `grid`, `integrated` (= grid + electricity), `regional_fees`.
- Example in HDN 7.4.1 uses `tariff_type=dso` for what table 3 calls `grid`.
- Version 2 of the SmartGridready template gives `grid`, `dso` and `integrated` another meaning. No API used it in December 2026, see [`schemas/smartgridready/`](../schemas/smartgridready/).
- CKW writes timestamps without seconds (`2026-12-03T23:00Z`), which version 1 of the template does not allow. They are read.
- Prices can be negative (HDN 5.4.3, annex 1).
- Tariffs can differ by location or customer (HDN 5.5). EKZ has four clusters from 2027.
- If nothing is published, the tariff rules define a fallback (HDN 7.2). At EKZ the standard tariff applies if the API is not available by 20:00 the day before. This project does not apply fallbacks, so the data cannot show if one applied.
- Other Swiss APIs: the evcc project has templates for BKW, CKW, EKZ and Groupe E.
