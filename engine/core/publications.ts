/**
 * When a utility publishes its day prices. fetch.ts logs every version of a day it stores; the
 * summary says when the utility usually publishes. No Node APIs, a website can import it.
 */
import { addDays, dayBounds, parseTimestamp } from "./time.ts";

/** One stored version of a day, as fetch.ts saw it. */
export interface Publication {
  /** The day the prices are for. */
  date: string;
  /** When fetch.ts stored this version, Swiss time. Exact to the interval of the runs. */
  retrieved_at: string;
  /** As the response states it. Not every utility fills it in correctly. */
  publication_timestamp: string | null;
  intervals: number;
  /** Intervals with a price per kWh. */
  priced: number;
  complete: boolean;
}

/** data/sources/days/<id>/publications.json */
export interface PublicationLog {
  $schema?: string;
  source: string;
  publications: Publication[];
}

export interface PublishedDay {
  date: string;
  published_at: string;
  /** utility: the publication_timestamp of the response, retrieved: when fetch.ts saw it first. */
  basis: "utility" | "retrieved";
  /** Minutes from publication to the start of the day; negative if published during the day. */
  lead_minutes: number;
}

export interface PublicationSummary {
  /** Complete days in the window that the summary is made from. */
  days: number;
  window_days: number;
  /** Median lead: 370 means 17:50 on the day before. */
  usual_lead_minutes: number | null;
  /** The shortest lead in the window: the latest a utility published. */
  latest_lead_minutes: number | null;
  /** The most recent day with complete prices. */
  last: PublishedDay | null;
}

export const PUBLICATION_WINDOW_DAYS = 30;
// A response is a few seconds older than its retrieval; more tolerance covers clock skew.
const SKEW_MS = 5 * 60_000;
// Day prices are not published earlier than this before the day starts.
const MAX_LEAD_MS = 3 * 24 * 60 * 60_000;

/**
 * When the complete prices of a day were published: the publication_timestamp of the response if it
 * is plausible, otherwise the time fetch.ts saw them. Some utilities state the time of their
 * yearly tariff, or of the request, as publication_timestamp.
 */
export function publishedDay(entry: Publication): PublishedDay {
  const start = dayBounds(entry.date)[0].ms;
  const retrieved = parseTimestamp(entry.retrieved_at).ms;
  let stated: number | undefined;
  try {
    stated = entry.publication_timestamp ? parseTimestamp(entry.publication_timestamp).ms : undefined;
  } catch {
    stated = undefined;
  }
  const plausible = stated !== undefined && stated <= retrieved + SKEW_MS && stated >= start - MAX_LEAD_MS;
  const at = plausible ? stated! : retrieved;
  return {
    date: entry.date,
    published_at: plausible ? entry.publication_timestamp! : entry.retrieved_at,
    basis: plausible ? "utility" : "retrieved",
    lead_minutes: Math.round((start - at) / 60_000),
  };
}

/** The first complete version of each day, sorted by date. */
export function publishedDays(log: Publication[]): PublishedDay[] {
  const first = new Map<string, Publication>();
  for (const entry of log) {
    if (!entry.complete) continue;
    const known = first.get(entry.date);
    if (!known || parseTimestamp(entry.retrieved_at).ms < parseTimestamp(known.retrieved_at).ms) first.set(entry.date, entry);
  }
  return [...first.values()].map(publishedDay).sort((a, b) => a.date.localeCompare(b.date));
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** When the days up to tomorrow were published, over the last windowDays days. */
export function publicationSummary(log: Publication[], today: string, windowDays = PUBLICATION_WINDOW_DAYS): PublicationSummary {
  const from = addDays(today, -windowDays + 1);
  const to = addDays(today, 1);
  const days = publishedDays(log).filter((day) => from <= day.date && day.date <= to);
  const leads = days.map((day) => day.lead_minutes);
  return {
    days: days.length,
    window_days: windowDays,
    usual_lead_minutes: median(leads),
    latest_lead_minutes: leads.length ? Math.min(...leads) : null,
    last: days.at(-1) ?? null,
  };
}
