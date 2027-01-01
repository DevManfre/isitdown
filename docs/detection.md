[← README](../README.md)

## 15. Detection delay

How long after a vendor publishes an incident does IsItDown read it? This page
is the measured answer, per adapter, over the last 90 days. It is regenerated
by a scheduled job ([9.4](development.md#94-tests-and-checks)), not by hand.

### 15.1 The figures

<!-- detection:begin -->
**Updated 2027-01-01.** 2.0 hours watched in 1 run(s) since 2027-01-01; 8,320 reads, 49 of them failed.

| Adapter | Pages watched | Incidents measured | Median delay | Worst case | Note |
|---|---:|---:|---:|---:|---|
| `statuspage` | 176 | 0 | — | — | no new incident while watching |
| `betterstack` | 9 | 0 | — | — | no new incident while watching |
| `rss` | 9 | 0 | — | — | no new incident while watching |
| `datadog` | 3 | 0 | — | — | no new incident while watching |
| `instatus` | 2 | 0 | — | — | no new incident while watching |
| `sorry` | 2 | 0 | — | — | no new incident while watching |
| `uptimecom` | 2 | 0 | — | — | no new incident while watching |
| `aws` | 1 | 0 | — | — | no new incident while watching |
| `azure` | 1 | 0 | — | — | no new incident while watching |
| `cstate` | 1 | 0 | — | — | no new incident while watching |
| `gcp` | 1 | 0 | — | — | no new incident while watching |
| `slack` | 1 | 0 | — | — | no new incident while watching |
<!-- detection:end -->

Read the count before the median: a median of one incident is one incident.

### 15.2 How it is measured

- For a few hours a day, a job reads every page in the bundled catalog through
  the same adapters the product uses, every three minutes — the default
  `pollIntervalMinutes`.
- An incident is measured when it is published *while the job is watching*. The
  delay runs from the publication time the page itself gives to the end of the
  first read that carried it, which is the definition the dashboard uses
  ([7.8](how-it-works.md#78-how-fast-an-incident-is-detected)).
- An incident already open on a page's first read is left out, and so is an old
  one reopened later: nobody was watching when they were published.
- A failed read is not corrected for. The incident waits for the next one, as it
  would on your machine.

With a read every three minutes and nothing else in the way, the median would be
about a minute and a half and the worst case about three. What exceeds that is
the vendor's own cache, a failed read, or a slow one.

### 15.3 What it does not say

- **Not how fast vendors are honest.** The clock starts when the vendor
  publishes, not when the service breaks. Only a probe of your own can
  see that second gap.
- **Not when you are told.** Quiet hours, routing and digests come after the
  read, and are your configuration.
- **Some adapters cannot be measured.** RSS, Instatus, Better Stack, Uptime.com,
  AWS and Azure pages give the time an incident *began*, not the time it was
  published. They are read at the same cadence, but the table has no delay for
  them rather than a guessed one.
- **Short incidents can be missed.** One opened and closed between two reads is
  in no figure here.
- **It depends on two clocks.** The vendor's and the job's; when the vendor's
  runs ahead, the delay counts as zero.
- **The hours are not the whole day.** The job watches in the afternoon UTC,
  which covers working hours in both Europe and the Americas.
