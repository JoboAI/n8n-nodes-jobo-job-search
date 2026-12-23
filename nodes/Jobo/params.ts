import {
  HIRING_SIGNAL_FILTERS,
  SIGNAL_MAX_LIST_VALUES,
  toList,
  type HiringSignalFilters,
  type IncludeExclude,
  type JobFeedParams,
  type JobSearchFilters,
} from "@jobo-ai/connector-core";

import { COMPANY_ID_SEPARATOR, resourceLocatorValue } from "./methods";

/**
 * Turn the nodes' raw parameter values into connector-core filter shapes.
 * Pure functions over plain objects, so both nodes (and the built-bundle
 * checks) share one mapping.
 */

type Raw = Record<string, unknown>;

/**
 * A parameter value the API would refuse, caught before the request. The
 * nodes turn it into a `NodeOperationError` for the item, since the fix is in
 * the node's settings rather than in the API call.
 */
export class ParameterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParameterError";
    Object.setPrototypeOf(this, ParameterError.prototype);
  }
}

/** Zero is the n8n default for an unset number field, so it must not be sent. */
function positive(value: unknown): number | undefined {
  return typeof value === "number" && value > 0 ? value : undefined;
}

/** A non-default `description_format`; Markdown is the API default and is not sent. */
function descriptionFormat(value: unknown): "html" | "enhanced" | "enhanced_html" | undefined {
  return value === "html" || value === "enhanced" || value === "enhanced_html" ? value : undefined;
}

function date(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Rows of a include/exclude fixedCollection: `{ include: [{ <field>: rlc }], exclude: [...] }`. */
function locatorRows(collection: unknown, half: "include" | "exclude", field: string): unknown[] {
  const rows = (collection as Record<string, unknown> | undefined)?.[half];
  if (!Array.isArray(rows)) return [];
  return rows.map((row) => (row as Raw | undefined)?.[field]);
}

/**
 * Company values from the Companies collection. A pick from the list carries
 * every board id of the company joined by commas, so a list value is split;
 * a typed value (ID, domain or whole name) is kept whole, since a company
 * name may itself contain a comma ("Acme, Inc.").
 */
export function companyValues(collection: unknown, half: "include" | "exclude"): string[] | undefined {
  const out: string[] = [];
  for (const locator of locatorRows(collection, half, "company")) {
    const value = resourceLocatorValue(locator);
    if (!value) continue;
    const mode = (locator as { mode?: unknown } | undefined)?.mode;
    if (mode === "list") out.push(...value.split(COMPANY_ID_SEPARATOR));
    else out.push(value);
  }
  return toList(out);
}

export function occupationValues(collection: unknown, half: "include" | "exclude"): string[] | undefined {
  const out: string[] = [];
  for (const locator of locatorRows(collection, half, "occupation")) {
    const value = resourceLocatorValue(locator);
    if (value) out.push(value);
  }
  return toList(out);
}

export interface SearchParameterValues {
  q?: unknown;
  location?: unknown;
  filters?: Raw;
  exclude?: Raw;
  companyFilter?: unknown;
  occupationFilter?: unknown;
  options?: Raw;
}

// Read the same inputs for execute (per item) and poll. Only evaluate a
// legacy expression if the user hasn't supplied a replacement, even a blank.
export function searchInputs(
  read: (name: string, fallback: string | Record<string, never>) => unknown,
): SearchParameterValues {
  const filters = read("filters", {}) as Raw;
  const locationFilter = read("locationFilter", {}) as { place?: { location?: unknown } };
  return {
    q: filters.q ?? read("q", ""),
    location: locationFilter.place?.location ?? read("location", ""),
    filters,
    exclude: read("exclude", {}) as Raw,
    companyFilter: read("companyFilter", {}),
    occupationFilter: read("occupationFilter", {}),
  };
}

/** Agency Jobs: "true" / "false" from the dropdown, or a boolean from an expression. */
function agencyJobs(value: unknown): boolean | undefined {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return undefined;
}

/** Search filters keyed by `JOB_SEARCH_FILTERS` keys. */
export function buildSearchFilters(values: SearchParameterValues): JobSearchFilters {
  const f = values.filters ?? {};
  const x = values.exclude ?? {};
  const o = values.options ?? {};

  return {
    q: typeof values.q === "string" && values.q.trim() !== "" ? values.q.trim() : undefined,
    location: resourceLocatorValue(values.location),
    sources: toList(f.sources),
    companies: companyValues(values.companyFilter, "include"),
    exclude_companies: companyValues(values.companyFilter, "exclude"),
    work_model: toList(f.work_model),
    employment_type: toList(f.employment_type),
    experience_level: toList(f.experience_level),
    language: toList(f.language),
    skills: toList(f.skills),
    exclude_skills: toList(x.exclude_skills),
    industries: toList(f.industries),
    exclude_industries: toList(x.exclude_industries),
    company_categories: toList(f.company_categories),
    exclude_company_categories: toList(x.exclude_company_categories),
    company_is_agency: agencyJobs(f.company_is_agency),
    job_categories: toList(f.job_categories),
    exclude_job_categories: toList(x.exclude_job_categories),
    job_subcategories: toList(f.job_subcategories),
    exclude_job_subcategories: toList(x.exclude_job_subcategories),
    occupation_ids: occupationValues(values.occupationFilter, "include"),
    exclude_occupation_ids: occupationValues(values.occupationFilter, "exclude"),
    min_salary_usd: positive(f.min_salary_usd),
    max_salary_usd: positive(f.max_salary_usd),
    posted_after: date(f.posted_after),
    posted_before: date(f.posted_before),
    discovered_after: date(f.discovered_after),
    discovered_before: date(f.discovered_before),
    // true is the API default, so only the non-default is worth sending.
    search_description: f.search_description === false ? false : undefined,
    sort:
      o.sort === "discovered_asc" || o.sort === "discovered_desc" || o.sort === "relevance" ? o.sort : undefined,
    description_format: descriptionFormat(o.description_format),
  };
}

/**
 * `include_fields` for the Options collection: an explicit selection wins;
 * Simplify alone means the core fields plus the summary; neither means the
 * full job (undefined, so the API default applies).
 */
export function includeFields(options: Raw | undefined): string[] | undefined {
  const selected = toList(options?.include_fields);
  if (selected) return selected;
  if (options?.simplify === true) return ["summary"];
  return undefined;
}

function pair(include: string[] | undefined, exclude: string[] | undefined): IncludeExclude | undefined {
  if (!include && !exclude) return undefined;
  return { ...(include ? { include } : {}), ...(exclude ? { exclude } : {}) };
}

/**
 * The Locations collection: `{ location: [{country, region, city}], place:
 * [{place: rlc}] }`. Blank parts are dropped (a missing region or city
 * matches the whole country); all-blank rows are discarded.
 *
 * A city or region without a country is refused here: the feed answers 400
 * for it, because "Springfield" alone names places in several countries.
 */
export function feedLocations(value: unknown): JobFeedParams["locations"] {
  const collection = value as { location?: Array<Record<string, unknown>>; place?: Array<Record<string, unknown>> } | undefined;
  const rows: Array<Record<string, unknown>> = [...(collection?.location ?? [])];

  for (const row of collection?.place ?? []) {
    const raw = resourceLocatorValue(row?.place);
    if (!raw) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = undefined;
    }
    if (!parsed || typeof parsed !== "object") {
      // Dropping it would silently widen the feed to every location.
      throw new ParameterError(
        `Location place "${raw}" is not a picked place. Pick it from the list, or use a Location row with country, region and city.`,
      );
    }
    rows.push(parsed as Record<string, unknown>);
  }

  const part = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : undefined);
  const locations = rows
    .map((row) => ({ country: part(row.country), region: part(row.region), city: part(row.city) }))
    .filter((location) => location.country || location.region || location.city)
    .map((location) => {
      if (!location.country) {
        const named = [location.city, location.region].filter(Boolean).join(", ");
        throw new ParameterError(
          `Feed location "${named}" has no country. Set Country on every location that has a Region or City; leave Region and City empty to match a whole country.`,
        );
      }
      return location;
    })
    .map((location) => ({
      ...(location.country ? { country: location.country } : {}),
      ...(location.region ? { region: location.region } : {}),
      ...(location.city ? { city: location.city } : {}),
    }));

  return locations.length > 0 ? locations : undefined;
}

export interface FeedParameterValues {
  feedFilters?: Raw;
  feedExclude?: Raw;
  companyFilter?: unknown;
  occupationFilter?: unknown;
  options?: Raw;
}

/** `POST /api/jobs/feed` body, without pagination. */
export function buildFeedParams(values: FeedParameterValues): JobFeedParams {
  const f = values.feedFilters ?? {};
  const x = values.feedExclude ?? {};
  const o = values.options ?? {};

  const params: JobFeedParams = {
    locations: feedLocations(f.locations),
    sources: toList(f.sources),
    work_models: toList(f.work_models),
    employment_types: toList(f.employment_types),
    experience_levels: toList(f.experience_levels),
    languages: toList(f.languages),
    exclude_sources: toList(x.exclude_sources),
    exclude_work_models: toList(x.exclude_work_models),
    exclude_employment_types: toList(x.exclude_employment_types),
    exclude_experience_levels: toList(x.exclude_experience_levels),
    exclude_languages: toList(x.exclude_languages),
    companies: pair(companyValues(values.companyFilter, "include"), companyValues(values.companyFilter, "exclude")),
    occupation_ids: pair(
      occupationValues(values.occupationFilter, "include"),
      occupationValues(values.occupationFilter, "exclude"),
    ),
    job_categories: pair(toList(f.job_categories), toList(x.job_categories)),
    job_subcategories: pair(toList(f.job_subcategories), toList(x.job_subcategories)),
    industries: pair(toList(f.industries), toList(x.industries)),
    company_primary_industries: pair(toList(f.company_primary_industries), toList(x.company_primary_industries)),
    company_categories: pair(toList(f.company_categories), toList(x.company_categories)),
    company_sizes: pair(toList(f.company_sizes), toList(x.company_sizes)),
    company_revenues: pair(toList(f.company_revenues), toList(x.company_revenues)),
    company_is_agency: agencyJobs(f.company_is_agency),
    posted_after: date(f.posted_after),
    include_reactivated: f.include_reactivated === true ? true : undefined,
    description_format: descriptionFormat(o.description_format),
    updated_after: date(f.updated_after),
    stable_scan: true,
  };

  // Absent rather than undefined-valued, so the JSON body carries only what was set.
  for (const key of Object.keys(params) as Array<keyof JobFeedParams>) {
    if (params[key] === undefined) delete params[key];
  }
  return params;
}

// ── Hiring Signals ───────────────────────────────────────────────────────────

/** Every signal filter key except `created_after`, which the signal trigger's poller owns. */
export const TRIGGER_SIGNAL_FILTER_KEYS: readonly string[] = HIRING_SIGNAL_FILTERS.map((filter) => filter.key).filter(
  (key) => key !== "created_after",
);

/**
 * Signal filters, keyed by `HIRING_SIGNAL_FILTERS` keys, from the node's
 * filter collections (one object per collection; their option names are the
 * keys). `keys` keeps only some: `COMPANY_SIGNAL_FILTER_KEYS` for one
 * company's signals, `TRIGGER_SIGNAL_FILTER_KEYS` for the trigger.
 *
 * Everything the API would refuse is refused here, before a request, as a
 * `ParameterError`: a list value with a comma (the API reads a comma as two
 * values), more values than a list takes, a number out of range, a date that
 * is not one. connector-core's `toSignalsQuery` makes the comma check too,
 * but throws a plain Error from inside the client call, which the node could
 * not tell from a failed request; it stays as the backstop.
 */
export function buildSignalFilters(collections: Raw[], keys?: readonly string[]): HiringSignalFilters {
  const merged: Raw = Object.assign({}, ...collections);
  const filters: Record<string, unknown> = {};

  for (const filter of HIRING_SIGNAL_FILTERS) {
    if (keys && !keys.includes(filter.key)) continue;
    const value = merged[filter.key];
    if (value == null) continue;

    switch (filter.kind) {
      case "stringList":
      case "enumList": {
        // A single string (an AI agent's or an expression's) is split on
        // commas; a list keeps each entry whole, so a comma inside one is
        // caught below rather than silently making two filters.
        const list = toList(value);
        if (!list) break;
        const withComma = list.find((entry) => entry.includes(","));
        if (withComma !== undefined) {
          throw new ParameterError(
            `"${withComma}" cannot be used in ${filter.label}: the signals API separates values with commas, so a value that contains one is read as two.`,
          );
        }
        if (list.length > SIGNAL_MAX_LIST_VALUES) {
          throw new ParameterError(
            `${filter.label} has ${list.length} values; the signals API takes at most ${SIGNAL_MAX_LIST_VALUES}.`,
          );
        }
        filters[filter.key] = list;
        break;
      }
      case "number": {
        const number = typeof value === "number" ? value : Number(value);
        // 0 is the field's unset state.
        if (!Number.isFinite(number) || number <= 0) break;
        const min = filter.min ?? 1;
        const max = filter.max ?? Number.POSITIVE_INFINITY;
        if (number < min || number > max) {
          throw new ParameterError(`${filter.label} must be from ${min} to ${max}, or 0 for no filter; got ${number}.`);
        }
        filters[filter.key] = Math.trunc(number);
        break;
      }
      case "boolean":
        if (value === true || value === "true") filters[filter.key] = true;
        break;
      case "date": {
        // The API takes a day, yyyy-MM-dd, and n8n's date picker gives a
        // date and time: the day the user picked is the part before the "T".
        const text = String(value).trim();
        if (text === "") break;
        const day = /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0];
        if (!day) throw new ParameterError(`${filter.label} must be a date as yyyy-MM-dd; got "${text}".`);
        filters[filter.key] = day;
        break;
      }
      case "dateTime": {
        // Passed unchanged: a created_at copied from a signal carries seven
        // decimal places, and created_after compares every one of them.
        const text = String(value).trim();
        if (text !== "") filters[filter.key] = text;
        break;
      }
    }
  }

  return filters as HiringSignalFilters;
}

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The company of Get Many for Company. Refused before a request when empty
 * (often an expression that resolved to nothing) or not a GUID: the API's
 * route only matches a GUID, and answers anything else with a bare 404.
 */
export function signalCompanyId(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  if (id === "") throw new ParameterError("A company id is required: Company ID is empty.");
  if (!GUID.test(id)) {
    throw new ParameterError(
      `Company ID "${id}" is not a Jobo company ID. Use the GUID in a signal's company.id or a job's company.id; to filter by website, use Get Many with Company Domains.`,
    );
  }
  return id;
}
