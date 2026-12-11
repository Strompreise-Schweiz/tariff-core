# tariff-core

The central repository of [Strompreise Schweiz](https://github.com/Strompreise-Schweiz): schemas,
validation, fetching and publishing. It holds code only. The data lives in two kinds of repos, which
hold only configuration, corrections and generated data and call the reusable workflows defined here:

- **Hub repo** [`strompreise-schweiz.github.io`](https://github.com/Strompreise-Schweiz/strompreise-schweiz.github.io):
  all utilities with constant and multilevel tariffs only, one folder each under `utilities/<slug>/`.
- **Own repo** per utility with day prices, or one that maintains its data itself (`ekz`, `bkw`, ...).

Every utility has the same four places, in its own repo or in `utilities/<slug>/` of the hub:

| Question | Place | Changed by |
|---|---|---|
| Where does the data come from? | `config/source.json` | a person |
| What does a person change? | `curation/<year>.json`, each change with a reason | a person |
| What is wrong with it? | `data/checks.json` | `build.ts` |
| What is published? | `data/` | `fetch.ts` and `build.ts` |

`data/` has two levels:

| Folder | Holds |
|---|---|
| `data/sources/` | the files of the utility, unchanged: the yearly file, and in `days/` what its day price APIs sent and when |
| `data/tariffs/` | the tariffs, repaired to VSE 1.0.1 and corrected: `<year>.json`, and the day prices of each dynamic tariff in `<year>/<tariff>/`. `customerGroups` says which tariffs belong together: `standard` is the basic supply of a household |

```text
tariff-core                         hub repo / own repo
  schemas/                         [utilities/<slug>/]config/source.json
  engine/                          [utilities/<slug>/]curation/<year>.json
  .github/workflows/reusable-*  <- .github/workflows/*.yml (one line each)
                                   [utilities/<slug>/]data/**  (generated)
```

All of it is served under one domain, see [`docs/stable-urls.md`](docs/stable-urls.md).

## What a person does

Everything published is built by the workflows. A person changes two files of a utility, nothing else:

1. **Read `data/checks.json`.** It lists what is wrong, per year. Each issue has a `code`, a `message`
   and an `owner`: `utility` (wrong in the file of the utility, ideally the utility fixes it), `project`
   (curation or configuration of this project) or `none` (for information). Errors leave the tariff out,
   or block the year if the whole file is broken. The [status page](https://data.strompreise-schweiz.ch/status.html)
   shows it for every utility.
2. **Fix it in `curation/<year>.json`**, every change with a `reason` and, where possible, `sourceUrl`:

   | Problem | Entry |
   |---|---|
   | A field of a tariff is wrong, such as voltage level 0 | `overrides` |
   | A tariff does not belong in the file, such as a test tariff | `removeTariffs` |
   | A tariff is missing | `addTariffs` |
   | Day prices miss a component, such as metering | `prices` |
   | The utility marks no standard tariff, or a fee does not apply to households | `customerGroups`, entry `standard` |
   | Tariffs that belong together, such as a dynamic tariff | `customerGroups`, an entry of its own |
   | It really is that way | `acceptIssues` |

   A deviation from the VSE format that many utilities share is fixed in the code instead, as a repair in
   [`engine/core/tariff-file.ts`](engine/core/tariff-file.ts).
3. **Push.** The workflow "Update tariffs" rebuilds `data/` and publishes it.

The original file stays unchanged in `data/sources/`, the corrected one is `data/tariffs/<year>.json`, and
`_meta.corrections` in it lists every change with its reason.

| Step | Script | Reads | Writes |
|---|---|---|---|
| Download | `engine/fetch.ts` | the URLs in `config/source.json` | `data/sources/`, unchanged |
| Build | `engine/build.ts` | `data/sources/`, `curation/` | `data/tariffs/`, `data/checks.json`, `data/index.json` |
| Check | `engine/validate.ts` | everything | nothing, fails on errors |
| Site | `engine/build-site.ts` | `data/` | GitHub Pages under `data.strompreise-schweiz.ch` |

The workflow [`reusable-update.yml`](.github/workflows/reusable-update.yml) runs download and build:
daily in the evening for day prices, and weekly and after every change to `curation/` or `config/`
for the yearly files.

## Documentation

- [`SCHEMA.md`](SCHEMA.md): file layout and formats
- [`docs/decisions.md`](docs/decisions.md): why it is built this way
- [`docs/scheduling.md`](docs/scheduling.md): timing of GitHub Actions and external triggers
- [`docs/stable-urls.md`](docs/stable-urls.md): URLs, limits and hosting
- [`docs/vse-notes.md`](docs/vse-notes.md): how the VSE documents and real files differ
- [`docs/adding-organization.md`](docs/adding-organization.md): adding an organization

## Running it locally

The engine is TypeScript and runs directly on Node.js 26, without a build step. The version is pinned
in [`.nvmrc`](.nvmrc), the same major version Vercel uses by default. Once, in this repo:

```bash
nvm install && nvm use    # Node.js from .nvmrc
npm install
```

On Ubuntu and WSL, Node.js 26 needs `libatomic1`: `sudo apt install libatomic1`.

Then from the root of an org repo or of the hub repo, with `tariff-core` next to it. In the hub, every
utility under `utilities/` is processed:

```bash
node ../tariff-core/engine/fetch.ts                   # download into data/sources/ (--tariffs, --prices)
node ../tariff-core/engine/build.ts                   # build data/ from data/sources/ and curation/
node ../tariff-core/engine/validate.ts                # checks
node ../tariff-core/engine/build-site.ts              # site preview in _site/ (no dependencies)
```

After a change to `curation/`, `build.ts` alone is enough: it works offline.

Each script prints its options with `--help`. Tests, from this repo: `npm test` and `npm run typecheck`.

## Code layout

```text
engine/
  core/        runs in Node and in the browser: types, repairs, curation, day prices, customer groups, validation
  lib/         Node only: files, repo layout and URLs, HTTP, command line
  *.ts         the scripts the workflows run
site/          status.html, served by the hub site at data.strompreise-schweiz.ch/status.html
```

A website imports [`engine/core/index.ts`](engine/core/index.ts) to check a file with the same rules
and issue codes as the workflows.

## License

MIT, see [`LICENSE`](LICENSE). This repo contains code only, no tariff data.
