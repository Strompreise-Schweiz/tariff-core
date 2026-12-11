/** data/index.json: one stable entry point per utility that lists every URL. */
import path from "node:path";

import { deepEqual, toJson } from "../core/json.ts";
import type { PublicationSummary } from "../core/publications.ts";
import type { SourceConfig, TariffDocument } from "../core/types.ts";
import { exists, readJsonIfExists, writeJson } from "./files.ts";
import { datesIn, paths, rawUrl, repositoryUrl, siteUrl } from "./repo.ts";

/** When a price source publishes, and which dynamic tariffs it feeds. */
export interface IndexPublication extends PublicationSummary {
  source: string;
  name: string;
  tariffs: string[];
}

export function writeIndex(root: string, org: SourceConfig, years: Map<number, TariffDocument>, publications: IndexPublication[] = []): void {
  const { slug } = org;
  const tariffsDir = paths.tariffs(root);
  const sorted = [...years.keys()].sort((a, b) => a - b);
  // Each dynamic tariff with day prices, once, with the years it has days in.
  const dynamic = new Map<string, { name: string; years: number[] }>();
  for (const year of sorted) {
    for (const tariff of years.get(year)!.tariffs.filter((t) => t.tariffForm === "dynamic")) {
      if (!datesIn(paths.tariffDays(root, year, tariff.id)).length) continue;
      const entry = dynamic.get(tariff.id) ?? { name: tariff.tariffName, years: [] };
      entry.years.push(year);
      dynamic.set(tariff.id, entry);
    }
  }
  const index = toJson({
    $comment: "Stable entry point for this utility. Every path under data/ is also served under site. " +
      "Start with tariffs: customerGroups of a yearly file says which tariffs belong together, standard is the basic supply of a household.",
    organization: org.name,
    slug,
    vse_id: org.vse_id,
    elcom_id: org.elcom_id ?? null,
    website: org.website ?? null,
    license: org.data_license ?? null,
    repository: repositoryUrl(root, slug),
    site: siteUrl(slug, ""),
    checks: siteUrl(slug, "checks.json"),
    tariffs: {
      current: exists(path.join(tariffsDir, "current.json")) ? siteUrl(slug, "tariffs/current.json") : null,
      years: Object.fromEntries(sorted.map((year) => [year, siteUrl(slug, `tariffs/${year}.json`)])),
      days: [...dynamic].map(([id, entry]) => ({
        tariff: id,
        name: entry.name,
        years: entry.years,
        latest: exists(paths.tariffLatest(root, id)) ? siteUrl(slug, `tariffs/current/${id}.json`) : null,
        // The site serves the current year, git every year.
        archive: rawUrl(root, slug, `data/tariffs/{year}/${id}/{date}.json`),
      })),
    },
    // When each day price API publishes. lead_minutes count back from the start of the day:
    // 370 is 17:50 on the day before, a negative value a publication during the day.
    publications: publications.map((entry) => ({ ...entry, log: siteUrl(slug, `sources/days/${entry.source}/publications.json`) })),
  });
  const file = path.join(paths.data(root), "index.json");
  if (!deepEqual(readJsonIfExists(file), index)) writeJson(file, index);
}
