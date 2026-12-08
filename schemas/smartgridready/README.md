# SmartGridready template for day price APIs

OpenAPI definitions for an API with dynamic tariffs, based on the VSE handbook HDN 2025. They are a
template by SmartGridready for utilities that build such an API, not a publication of the VSE. Copied
unchanged from [SGrSpecifications](https://github.com/SmartGridready/SGrSpecifications/tree/master/DynamicTariff)
(commit `bf658f6`) under the [BSD 3-Clause License](LICENSE).

| File | Version | For |
|---|---|---|
| [`dynamic_tariff_vse_openapi_v1.yaml`](dynamic_tariff_vse_openapi_v1.yaml) | 1.0.5 | 2026 |
| [`dynamic_tariff_vse_openapi_v2.yaml`](dynamic_tariff_vse_openapi_v2.yaml) | 2.0.1 | 2027 |

## How this project uses them

- **Checking:** `build.ts` checks every stored response of a day price API against `TariffResponse` of
  both versions. The result is in `data/checks.json` under `sources.days[].smartgridready`. It is
  information only and does not block publication.
- **Reading:** both versions are read. The version is recognized by the content, not by the URL.
- **Writing:** day files stay in the format of version 1, with the additions in
  [`SCHEMA.md`](../../SCHEMA.md).

The endpoints `/customerTariffs` and `/emsLink` of version 2 need the login of a customer and are not used.

## From version 2 to version 1

The same names have another meaning in version 2, see [`engine/core/price-v2.ts`](../../engine/core/price-v2.ts):

| Version 2 | Published as |
|---|---|
| `electricity`, `feed_in`, `regional_fees` | The same component |
| `grid` (without national fees) and `national_fees` | `grid`, the sum |
| `grid` and `dso`, without `national_fees` | `grid`, with the price per kWh of `dso` |
| `grid` alone | `grid`, with a note that the national fees may be missing |
| `dso` alone | `grid` without the base price, which includes metering |
| `integrated` | `integrated` without the base price, which includes metering |
| `metering`, `refund` | Left out, they are in the yearly file |
| `dso_complete`, `integrated_complete` | Left out, they include fees that depend on the location |
| Unit `CHF/kW/m` | `CHF_kW_m` |

What was changed or left out is in `_meta.source.notes` of each day file and in `days[].notes` of
`data/checks.json`.
