# n8n-nodes-jobo-job-search

n8n community node for [Jobo](https://jobo.world) — search and sync millions of live job listings
collected from employer career sites and 200+ applicant tracking systems.

Full setup and filter docs: [jobo.world/docs/connectors/n8n](https://jobo.world/docs/connectors/n8n).

Four-minute video, from install to a published workflow: [How to send new jobs to Slack with n8n](https://youtu.be/L7j_5C9gwSY).
Three more videos build a full workflow each: [rank new jobs against a CV](https://youtu.be/-6TqrVQWlGE),
[draft sales emails from hiring signals](https://youtu.be/cHaWDsYwlNI) and
[write a weekly portfolio hiring note](https://youtu.be/eH7igEexQfg).

## Nodes

**Jobo** — Job (Search, Get, Get Many/Feed, Get Expired), Company (Get), Hiring Signal (Get Many, Get Many
for Company), Location (Geocode).

**Jobo Webhook Trigger** — receives new matching jobs from Jobo within minutes; registers its own webhook.

**Jobo Trigger** — polls for newly indexed jobs matching your filters.

**Jobo Hiring Signal Trigger** — polls for new hiring signals matching your filters.

Search and the trigger take every filter of `POST /api/jobs/search`; Get Many takes every filter of
`POST /api/jobs/feed`:

- **Companies** — a searchable picker (sends every Jobo company id of the company you pick), or a typed
  company id, website domain or whole name. Include or exclude.
- **Occupations** — searchable by occupation, subcategory or category name; plus Job Category and Job
  Subcategory dropdowns with live job counts. Include or exclude.
- **Skills, industries, sources, company categories** — dropdowns with live job counts. Include or exclude.
- Location, languages, work model, employment type, experience level, salary, posted / discovered dates,
  title-only matching; on the feed also company size, revenue, and primary industry.
- **Options** — sort (relevance or by discovery time), description format (Markdown, HTML, or the beta Enhanced and Enhanced HTML), which heavy
  fields to return, and **Simplify** (core fields plus the summary — the setting to use when an AI agent
  calls the node as a tool).

Every field description lists its accepted values and ID formats, so an AI agent using the node as a
tool can fill them in.

Search reaches at most the first 100,000 matches, the deepest the API pages; a Return All that stops there
writes a warning to the n8n log. Get Many (Feed) has no such limit. Location → Geocode bills each successful
lookup.

For **Search** and **Jobo Trigger**, use **Filters → Query** for keywords and **Location → Add Location**
to pick a place or enter its name. For **Get Expired**, set **Options → Expired Since** or leave it out
to use the last 24 hours.

### Hiring Signals

A hiring signal is one event at one company, detected from its job postings: a hiring surge, a first job in a
new country, a leadership search, a new technology, a slowdown. See the
[Hiring Signals guide](https://jobo.world/docs/guides/hiring-signals).

- **Hiring Signal → Get Many** (`GET /api/signals`) takes every filter of that endpoint, in three
  collections: Company Filters, Signal Filters, and Thresholds and Dates. **Get Many for Company**
  (`GET /api/companies/{id}/signals`) takes a Jobo company ID and the filters that endpoint takes.
- Both page up to 200 signals per request and ask for no more than **Limit** still wants. **Return All**
  stops at 1,000 signals, with a warning in the n8n log when more matched.
- **Options → Sort** is **Detected (Newest Day First)** by default. **Stored (Oldest First)** (`sort=created_asc`)
  returns signals in the order Jobo stored them: with **Created After** set to the `created_at` of the last
  signal a run read, the next run continues exactly where that one stopped.
- Each item is the signal as returned, plus `summary` (one sentence, as Jobo's dashboard words it),
  `type_label` and `strength_band`.
- **Jobo Hiring Signal Trigger** records a starting point on its first run. Under **Polling Options**,
  **Minimum Interval** controls how often it calls the API. **Max Signals per Poll** caps each poll
  at 50 signals by default, up to 1,000. Remaining signals arrive on later polls.
  Choose at least one narrowing filter (signal types, company domains or IDs, countries, sizes,
  industries, categories, funding stages, functions, roles, seniority, technologies, skills, technology
  categories, or job countries, regions or cities).
- The trigger reads the stored order (`sort=created_asc`) and asks only for signals stored after the last one
  it delivered, so each signal is read, and billed, once. Its saved position is that signal's `created_at`
  as the API sent it, microseconds included, plus the API's cursor while more signals are waiting. It needs
  an API that has the stored order.

Every signal returned is billed at ten times the price of a job, and a signal read again is billed again:
your plan's included signals first, then your wallet, with no per-signal charge on Unlimited. A request that
returns nothing is free. Hiring Signals needs a live key that belongs to an account.

### Node versions

New Jobo and Jobo Trigger nodes are version 2, where Skills is a dropdown. Workflows saved with 0.2.0 or earlier keep version 1:
Skills stays a free-entry list and every saved parameter means what it did. Everything else new appears in
both versions.

Workflows saved through 0.7.1 keep their original query, location, expiry, signal sort and polling settings.
Those old values stay hidden. Adding a setting in the new collections overrides its saved value, even
when you leave a text field blank. Removing the override restores the old value.

## Installation

In n8n, go to **Settings → Community nodes → Install**, enter the package name, and confirm:

```
n8n-nodes-jobo-job-search
```

Self-hosted n8n only — community nodes cannot be installed on n8n Cloud unless the node is verified.

## Example workflow

Post newly discovered remote Rust jobs to Slack, checked hourly:

1. **Jobo Trigger** — leave **Polling Options → Minimum Interval** at **Every Hour**, then under *Filters* set
   **Query** to `rust engineer` and **Work Model** to `Remote`. The trigger records a
   `discovered_after` watermark, so each run returns only jobs that are new since the last one;
   the first run returns nothing and simply establishes the starting point.
2. **Slack → Send Message** — map `{{ $json.title }}` and `{{ $json.apply_url }}` into the message.

At least one narrowing filter (query, location, companies, occupations, sources, skills, industries, job
categories or job subcategories) is required on the trigger. Without one it matches every job Jobo indexes and fails loudly rather than running up a bill.

## Jobo Webhook Trigger

The same filters without polling. Activating the workflow registers a webhook with your API key and deactivating it
removes it, so there is no URL to copy. New jobs arrive within a few minutes, up to 25 per execution, each billed
once per 30 days. **Max Jobs per Day** caps the spend, and **Listen for test event** sends three real jobs at once.

Your n8n needs a public HTTPS address on port 443 (`WEBHOOK_URL`). Without one, use Jobo Trigger.

## Poll Times vs Minimum Interval

n8n adds its own *Poll Times* field to every polling node and hard-codes the default to **Every
Minute** — a node cannot narrow that list or change that default. Left alone, that is 1,440 API
calls a day per workflow, for a trigger nobody deliberately configured.

So the trigger carries its own **Minimum Interval** (default *Every Hour*, floor 15 minutes), and
that is the one that decides. A tick arriving sooner is skipped without any HTTP request at all.
Setting *Poll Times* faster than *Minimum Interval* therefore changes nothing; setting it slower
does work, since n8n simply never fires the tick.

Nothing is missed either way. A poll returns everything indexed since the previous one, however
long ago that was. Search is metered per job returned, not per request, and a poll that finds
nothing new returns nothing once the newest matching job is more than five minutes old — so
polling more often costs no more.

## Credentials

One field: your Jobo API key (`jbe_live_…` or `jbe_test_…`), from
[enterprise.jobo.world/api-keys](https://enterprise.jobo.world/api-keys?src=n8n). No Jobo account yet?
[Sign up free](https://enterprise.jobo.world/register?src=n8n) first — the $5 free starting balance is
enough to try the node. The credential test issues a
`page_size=1` search — deliberately, because the balance precheck prices the *requested* page size, so a
larger probe can require more remaining shared allowance or wallet cover just to verify a key.

## Cost, and the one mistake to avoid

Search is metered per job **returned**; a poll that returns nothing costs nothing. A Job Search plan uses its
shared allowance first, then its normal job rate. Without that plan, Search uses the signed-in direct
rate (public list $3 per 1,000 jobs). The Unlimited plan has no per-job charge on Search, within its request
rate limits. With a correctly persisted
watermark, **cost does not depend on how often the trigger polls**. Filter breadth is what drives the bill.

The failure mode worth engineering against is a watermark that never advances. It looks correct in testing
(the results are right) and multiplies the bill by the lookback-to-interval ratio. The trigger therefore
persists its watermark in workflow static data rather than recomputing a relative window, and refuses to
run without at least one narrowing filter.

Three behaviours that follow from this and may surprise you:

- **The first run returns nothing.** It records a starting point. n8n treats a trigger's first run as a
  sample, and backfilling the whole index would be both surprising and expensive.
- **The poll after new jobs re-reads one minute.** A job can be indexed a few seconds behind the newest one
  a poll saw, so while the newest matching job is less than five minutes old, the next poll reads again,
  and bills, the matching jobs indexed in the minute up to it. They are not emitted twice. Once the newest
  job is older than that, polls start just after it, and a poll that finds nothing new is free.
- **A burst arrives over several polls.** One poll returns at most 250 jobs. Polls read new jobs oldest
  first (`sort: discovered_asc`, keyed on the immutable first-indexed time), so a poll that stops at that
  cap leaves a clean resume point, and the next poll carries on from it. The only window that cannot be
  resumed — more than 250 matching jobs indexed in the same second — fails loudly rather than skipping
  jobs.

For high volume or push-style delivery, use a Jobo Outbound Feed instead. It uses the same
shared allowance/normal job pricing, or has no per-job charge on Unlimited.

## Why there are no runtime dependencies

n8n verification forbids them. `@jobo-ai/connector-core` — which carries the shared filter definitions,
retry policy, credit accounting and watermark logic used by every Jobo connector — is a `devDependency`
inlined at build time (`tsup --noExternal`). HTTP goes through `this.helpers.httpRequest`, bridged into
connector-core's injectable transport, so the node uses n8n's own HTTP stack while still sharing behaviour
with the WordPress, Sheets and MCP connectors.

`n8n-workflow` stays external — it is a peer supplied by the host.

## Development

```bash
npm install && npm run build && npm run verify
```

`npm run verify` asserts the verification constraints locally: zero runtime dependencies, no `overrides`,
MIT, the discovery keyword, a public repo, a valid `n8n` manifest, and no filesystem / child-process /
env-var access **in the built bundle** (source-only checks would miss anything arriving through an inlined
dependency).

The official scanner resolves packages by name from the npm registry, so it only runs post-publish:

```bash
npm run scan
```

## Publishing

Since 1 May 2026 n8n rejects locally published community nodes: releases must come from GitHub Actions
with npm provenance — never `npm publish` from a laptop.

This subtree doesn't publish itself. It's mirrored one-way into the public
[`JoboAI/n8n-nodes-jobo-job-search`](https://github.com/JoboAI/n8n-nodes-jobo-job-search) repo by the monorepo's
`connectors-mirror.yml`, and that mirror's own `.github/workflows/release.yml` is the actual publish path —
cutting a GitHub release (`vX.Y.Z`) there builds, verifies, and `npm publish --provenance`s. `@jobo-ai/connector-core`
must already be on npm before that release runs, since the mirror resolves it from the registry rather than
a workspace link. See [`../RELEASING.md`](../RELEASING.md) for the full sequencing and the verification-form
step that follows a publish.

## Licence

MIT. `nodes/Jobo/jobo.svg` is the official Jobo mark, byte-identical to `brand-kit/favicon.svg` in the
monorepo.
