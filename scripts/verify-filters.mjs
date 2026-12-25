/**
 * Assert the built nodes' filter surface against the shared contract
 * (Jobo.Connectors/contracts/filters.json, generated from connector-core's
 * JOB_SEARCH_FILTERS / JOB_FEED_FILTER_KEYS). This is what makes the core's
 * "a filter cannot exist in one connector and quietly go missing from
 * another" promise enforceable for n8n — in both directions: every contract
 * filter must be exposed, and every exposed filter must be a contract key.
 *
 * Runs against the BUILT bundle like verify-constraints.mjs — the shipped
 * property schema is the artifact users see, not the TypeScript.
 *
 * The public one-way mirror of n8n/ does not contain ../contracts/, so the
 * script exits 0 with a notice when the contract is absent; monorepo CI is
 * where it bites.
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const contractPath = join(root, "..", "contracts", "filters.json");

if (!existsSync(contractPath)) {
  console.log("filters contract not present (public mirror build) — skipping filter drift checks");
  process.exit(0);
}

const contract = JSON.parse(readFileSync(contractPath, "utf8"));
const require = createRequire(import.meta.url);

const failures = [];
const check = (label, ok, detail = "") => {
  if (ok) {
    console.log(`  ok    ${label}`);
  } else {
    failures.push(detail || label);
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
};

const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

const searchKeys = contract.search_filters.map((f) => f.key);
const feedKeys = contract.feed_filter_keys;
const { enums } = contract;

/** Resource locators in fixedCollections. Hidden legacy fields don't expose filters. */
const TOP_LEVEL_SEARCH = {
  locationFilter: ["location"],
  companyFilter: ["companies", "exclude_companies"],
  occupationFilter: ["occupation_ids", "exclude_occupation_ids"],
};
const TOP_LEVEL_FEED = { companyFilter: ["companies"], occupationFilter: ["occupation_ids"] };
/** Output options that are not filters. */
const NON_FILTER_OPTIONS = ["include_fields", "simplify"];

/** The properties a node shows for a version / resource / operation. */
function visible(instance, version, show) {
  return instance.description.properties.filter((p) => {
    const conditions = p.displayOptions?.show ?? {};
    for (const [key, values] of Object.entries(conditions)) {
      if (key === "@version") {
        const ok = values.some((v) =>
          typeof v === "object" && v?._cnd ? version >= (v._cnd.gte ?? -Infinity) : v === version,
        );
        if (!ok) return false;
      } else if (show[key] !== undefined && !values.includes(show[key])) {
        return false;
      }
    }
    return true;
  });
}

function collectionOptions(properties, name) {
  const collection = properties.find((p) => p.name === name && p.type === "collection");
  return collection ? collection.options : [];
}

function optionValues(options, name) {
  const field = options.find((o) => o.name === name);
  return (field?.options ?? []).map((o) => o.value);
}

function exposedSearchKeys(properties) {
  const keys = new Set();
  for (const p of properties) {
    if (p.type !== "fixedCollection") continue;
    for (const key of TOP_LEVEL_SEARCH[p.name] ?? []) keys.add(key);
  }
  for (const name of ["filters", "exclude", "options"]) {
    for (const option of collectionOptions(properties, name)) keys.add(option.name);
  }
  return keys;
}

function checkSearchSurface(label, properties, { trigger }) {
  const exposed = exposedSearchKeys(properties);
  const filters = collectionOptions(properties, "filters");
  const exclude = collectionOptions(properties, "exclude");
  const options = collectionOptions(properties, "options");

  // Fields a trigger leaves out on purpose: the poll owns the watermark and
  // the order, and posted_before has no use on a forward-moving sync.
  const triggerGaps = ["discovered_after", "discovered_before", "sort", "posted_before"];

  for (const key of searchKeys) {
    if (trigger && triggerGaps.includes(key)) {
      check(`${label}: "${key}" deliberately not exposed`, !exposed.has(key));
      continue;
    }
    check(`${label}: search filter "${key}" exposed`, exposed.has(key));
  }
  for (const option of [...filters, ...exclude]) {
    check(`${label}: "${option.name}" is a contract search filter`, searchKeys.includes(option.name));
  }
  for (const option of options) {
    check(
      `${label}: option "${option.name}" is a contract key or output option`,
      searchKeys.includes(option.name) || NON_FILTER_OPTIONS.includes(option.name),
    );
  }

  for (const [field, values] of [
    ["work_model", enums.work_models],
    ["employment_type", enums.employment_types],
    ["experience_level", enums.experience_levels],
    ["language", enums.languages],
  ]) {
    check(`${label}: "${field}" options match canonical enums`, sameSet(optionValues(filters, field), values));
  }
  if (!trigger) {
    check(`${label}: "sort" options match canonical enums`, sameSet(optionValues(options, "sort"), enums.search_sorts));
  }
  check(
    `${label}: "description_format" options match canonical enums`,
    sameSet(optionValues(options, "description_format"), enums.description_formats),
  );
}

console.log("n8n filter contract:\n");

// ── Action node ──────────────────────────────────────────────────────────────
const { Jobo } = require(join(root, "dist", "nodes", "Jobo", "Jobo.node.js"));
const action = new Jobo();
const versions = [].concat(action.description.version);

for (const version of versions) {
  const search = visible(action, version, { resource: "job", operation: "search" });
  checkSearchSurface(`v${version} search`, search, { trigger: false });

  const skills = collectionOptions(search, "filters").find((o) => o.name === "skills");
  check(
    `v${version} search: skills is ${version === 1 ? "a free-text list (saved v1 shape)" : "a picker"}`,
    version === 1 ? skills?.type === "string" && skills?.typeOptions?.multipleValues : skills?.type === "multiOptions",
  );

  // ── Feed (plural keys are the feed wire contract) ──────────────────────────
  const feed = visible(action, version, { resource: "job", operation: "feed" });
  const feedFilters = collectionOptions(feed, "feedFilters");
  const feedExclude = collectionOptions(feed, "feedExclude");
  const feedOptions = collectionOptions(feed, "options");
  const feedExposed = new Set([...feedFilters, ...feedExclude, ...feedOptions].map((o) => o.name));
  for (const p of feed) for (const k of TOP_LEVEL_FEED[p.name] ?? []) feedExposed.add(k);

  for (const key of feedKeys) {
    check(`v${version} feed: feed key "${key}" exposed`, feedExposed.has(key));
  }
  for (const option of [...feedFilters, ...feedExclude, ...feedOptions]) {
    check(`v${version} feed: "${option.name}" is a contract feed key`, feedKeys.includes(option.name));
  }
  for (const [field, values] of [
    ["work_models", enums.work_models],
    ["employment_types", enums.employment_types],
    ["experience_levels", enums.experience_levels],
    ["languages", enums.languages],
    ["company_sizes", enums.company_sizes],
    ["company_revenues", enums.company_revenues],
  ]) {
    check(`v${version} feed: "${field}" options match canonical enums`, sameSet(optionValues(feedFilters, field), values));
  }
  for (const [field, values] of [
    ["exclude_work_models", enums.work_models],
    ["exclude_employment_types", enums.employment_types],
    ["exclude_experience_levels", enums.experience_levels],
    ["exclude_languages", enums.languages],
  ]) {
    check(`v${version} feed: "${field}" options match canonical enums`, sameSet(optionValues(feedExclude, field), values));
  }
}

// ── Trigger node ─────────────────────────────────────────────────────────────
const { JoboTrigger } = require(join(root, "dist", "nodes", "Jobo", "JoboTrigger.node.js"));
const trigger = new JoboTrigger();
for (const version of [].concat(trigger.description.version)) {
  checkSearchSurface(`trigger v${version}`, visible(trigger, version, {}), { trigger: true });
}
const { JoboWebhookTrigger } = require(join(root, "dist", "nodes", "Jobo", "JoboWebhookTrigger.node.js"));
checkSearchSurface("webhook trigger", visible(new JoboWebhookTrigger(), 1, {}), { trigger: true });

// ── Hiring Signals (contracts/signals.json, from HIRING_SIGNAL_FILTERS) ──────
const signalsPath = join(root, "..", "contracts", "signals.json");
if (!existsSync(signalsPath)) {
  console.log("  signals contract not present — skipping hiring signal drift checks");
} else {
  const signals = JSON.parse(readFileSync(signalsPath, "utf8"));
  const signalKeys = signals.filters.map((f) => f.key);
  const companyKeys = signals.company_filter_keys;
  /** The collections the signal filters sit in; see SIGNAL_COLLECTIONS in descriptions.ts. */
  const SIGNAL_COLLECTION_NAMES = ["signalCompanyFilters", "signalFocusFilters", "signalThresholds"];
  const signalEnums = { types: signals.enums.signal_types, seniority: signals.enums.seniority, company_sizes: signals.enums.company_sizes };

  const checkSignalSurface = (label, properties, expected) => {
    const options = SIGNAL_COLLECTION_NAMES.flatMap((name) => collectionOptions(properties, name));
    const exposed = options.map((o) => o.name);
    for (const key of signalKeys) {
      if (expected.includes(key)) check(`${label}: signal filter "${key}" exposed`, exposed.includes(key));
      else check(`${label}: "${key}" deliberately not exposed`, !exposed.includes(key));
    }
    for (const name of exposed) {
      check(`${label}: "${name}" is a contract signal filter`, signalKeys.includes(name));
    }
    check(`${label}: no filter exposed twice`, new Set(exposed).size === exposed.length);
    for (const [field, values] of Object.entries(signalEnums)) {
      if (!exposed.includes(field)) continue;
      check(`${label}: "${field}" options match the contract`, sameSet(optionValues(options, field), values));
    }
    for (const filter of signals.filters.filter((f) => f.kind === "number" && exposed.includes(f.key))) {
      const field = options.find((o) => o.name === filter.key);
      check(`${label}: "${filter.key}" maximum matches the contract`, field?.typeOptions?.maxValue === filter.max);
    }
  };

  for (const version of versions) {
    checkSignalSurface(
      `v${version} signals`,
      visible(action, version, { resource: "hiringSignal", operation: "getAll" }),
      signalKeys,
    );
    checkSignalSurface(
      `v${version} company signals`,
      visible(action, version, { resource: "hiringSignal", operation: "getAllForCompany" }),
      companyKeys,
    );
  }

  const { JoboHiringSignalTrigger } = require(join(root, "dist", "nodes", "Jobo", "JoboHiringSignalTrigger.node.js"));
  const signalTrigger = new JoboHiringSignalTrigger();
  for (const version of [].concat(signalTrigger.description.version)) {
    // The poller owns created_after.
    checkSignalSurface(
      `signal trigger v${version}`,
      visible(signalTrigger, version, {}),
      signalKeys.filter((key) => key !== "created_after"),
    );
    const notice = signalTrigger.description.properties.find((p) => p.type === "notice")?.displayName ?? "";
    for (const filter of signals.filters.filter((f) => f.narrowing)) {
      const field = SIGNAL_COLLECTION_NAMES.flatMap((name) => collectionOptions(signalTrigger.description.properties, name)).find(
        (o) => o.name === filter.key,
      );
      check(`signal trigger: notice names narrowing filter "${filter.key}"`, !!field && notice.includes(field.displayName));
    }
  }
}

console.log("");
if (failures.length > 0) {
  console.error(`${failures.length} filter-contract violation(s).`);
  process.exit(1);
}
console.log("Filter surface matches the shared contract.");
