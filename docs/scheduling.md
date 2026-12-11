# Scheduling

## What GitHub Actions guarantees

No start time is guaranteed. The GitHub documentation states that the `schedule` event can be delayed
during high load and that queued jobs may be dropped.

Measured in this project with a cron of 17:30 UTC (August to November 2026):

| | EKZ | BKW |
|---|---|---|
| Runs | 64 | 68 |
| Median delay | 2 h 58 min | 3 h 04 min |
| 90th percentile | 4 h 17 min | 4 h 36 min |
| Longest | 8 h 03 min | 8 h 03 min |

Measured from `retrieved_at` in the archive of version 3. In December 2026 the evening runs started
between 01:00 and 11:00 UTC the next morning, 6 to 16 hours late: the cron alone no longer brings
tomorrow's prices on the evening before.

## What is set up

`update-prices.yml` runs three times per evening in `Europe/Zurich` (`timezone:` key, available since
March 2026). The runs are idempotent: if the data is there, nothing changes and nothing is committed.
`update-tariffs.yml` fetches the yearly files and rebuilds weekly, and also after a change to
`curation/` or `config/`, so a correction is online within minutes.

The run fails if tomorrow's prices are missing or incomplete after 21:00. GitHub then notifies the person who last changed the schedule, depending on their notification settings.
Set `alert_after_hour` per price source if a utility publishes later.

## For a reliable time: external trigger

A scheduler outside GitHub starts `update-prices.yml` of every org repo with day prices through the
`workflow_dispatch` API, every hour. The start is then close to the requested time, although the job
can still wait for a runner. The scheduler needs a fine-grained token with `Actions: write` on the org
repos. The cron entries stay as a fallback, and runs are idempotent, so an extra run changes nothing.
Only the day prices run hourly; `update-tariffs.yml` keeps its weekly schedule.

```bash
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Accept: application/vnd.github+json" \
  https://api.github.com/repos/Strompreise-Schweiz/<repo>/actions/workflows/update-prices.yml/dispatches \
  -d '{"ref":"main"}'
```

Hourly runs also make the publication log exact to the hour: `data/sources/days/<id>/publications.json`
records when each version of a day was stored (see `SCHEMA.md`).

## Other behaviour

- GitHub disables scheduled workflows in a public repo after 60 days without repository activity.
  Repos with day prices commit daily. Utilities with constant and multilevel tariffs only live in
  the hub repo, which stays active as long as any of them changes. If it is ever disabled, the GitHub
  notification and the "Enable workflow" button handle that case.
- Runs in one repo do not overlap, because the workflow sets `concurrency`.
