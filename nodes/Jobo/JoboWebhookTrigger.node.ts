import { createHmac, timingSafeEqual } from "node:crypto";
import {
  NodeApiError,
  NodeConnectionTypes,
  NodeOperationError,
  type IDataObject,
  type IHookFunctions,
  type INodeType,
  type INodeTypeDescription,
  type IWebhookFunctions,
  type IWebhookResponseData,
  type JsonObject,
} from "n8n-workflow";
import {
  JoboApiError,
  toJobSearchBody,
  type CreateJobWebhookRequest,
  type JobWebhookDelivery,
} from "@jobo-ai/connector-core";

import { joboClient } from "./transport";
import { listSearch, loadOptions } from "./methods";
import {
  companyFilter,
  locationFilter,
  occupationFilter,
  searchExcludeOptions,
  searchFilterOptions,
  searchOutputOptions,
} from "./descriptions";
import { buildSearchFilters, includeFields, searchInputs } from "./params";

const DEFAULT_MAX_JOBS_PER_DAY = 500;

/** Real jobs sent at once to a workflow under test, so nobody waits for the next new job. */
const TEST_JOBS = 3;

/** Deliveries remembered, to drop one Jobo repeats because our answer got lost. */
const REMEMBERED_DELIVERIES = 50;

/** What the node keeps about its registration between activations and executions. */
interface Registration {
  webhookId?: string;
  secret?: string;
  /** The registration as it was sent, to notice edited filters. */
  registered?: string;
  deliveries?: string[];
}

export class JoboWebhookTrigger implements INodeType {
  description: INodeTypeDescription = {
    displayName: "Jobo Webhook Trigger",
    name: "joboWebhookTrigger",
    icon: { light: "file:jobo.svg", dark: "file:jobo-dark.svg" },
    group: ["trigger"],
    version: 1,
    subtitle: '={{"New job matching filters"}}',
    description:
      "Starts the workflow within minutes of a matching job being indexed. Registers its own webhook with Jobo; your n8n must be reachable from the internet.",
    defaults: { name: "Jobo Webhook Trigger" },
    inputs: [],
    outputs: [NodeConnectionTypes.Main],
    credentials: [{ name: "joboApi", required: true }],
    webhooks: [{ name: "default", httpMethod: "POST", responseMode: "onReceived", path: "webhook" }],
    properties: [
      {
        displayName:
          "Nothing to set up at Jobo: activating the workflow registers this webhook with your API key, and deactivating removes it. Set at least one filter. Jobs indexed from then on arrive within a few minutes, up to 25 per execution. Each job is billed once per 30 days, and Max Jobs per Day caps the spend. If your n8n has no public HTTPS address, use Jobo Trigger, which polls.",
        name: "setupNotice",
        type: "notice",
        default: "",
      },
      {
        displayName: "Filters",
        name: "filters",
        type: "collection",
        placeholder: "Add Filter",
        default: {},
        options: searchFilterOptions(2, true),
      },
      locationFilter({}),
      companyFilter({}),
      occupationFilter({}),
      {
        displayName: "Exclude",
        name: "exclude",
        type: "collection",
        placeholder: "Add Exclusion",
        default: {},
        description: "Leave out jobs matching any of these",
        options: searchExcludeOptions(),
      },
      {
        displayName: "Max Jobs per Day",
        name: "maxJobsPerDay",
        type: "number",
        typeOptions: { minValue: 1, maxValue: 10_000 },
        default: DEFAULT_MAX_JOBS_PER_DAY,
        description: "Most jobs to receive, and pay for, in one day (UTC). The rest wait for the next day.",
      },
      {
        displayName: "Options",
        name: "options",
        type: "collection",
        placeholder: "Add Option",
        default: {},
        options: searchOutputOptions(true),
      },
    ],
  };

  methods = { loadOptions, listSearch };

  webhookMethods = {
    default: {
      async checkExists(this: IHookFunctions): Promise<boolean> {
        const saved = this.getWorkflowStaticData("node") as Registration;
        if (!saved.webhookId || !saved.secret || saved.registered !== JSON.stringify(registration(this))) return false;
        try {
          const { data } = await (await joboClient(this)).getWebhook(saved.webhookId);
          return data.status !== "disabled";
        } catch (error) {
          if (error instanceof JoboApiError && error.status === 404) return false;
          throw new NodeApiError(this.getNode(), error as JsonObject);
        }
      },

      async create(this: IHookFunctions): Promise<boolean> {
        const wanted = registration(this);
        if (!isPublic(wanted.url)) throw unreachable(this);

        const testing = this.getMode() === "manual";
        const client = await joboClient(this);
        let created;
        try {
          created = (await client.createWebhook(testing ? { ...wanted, send_recent: TEST_JOBS } : wanted)).data;
          if (testing && created.matched_last_7_days === 0) await client.deleteWebhook(created.id);
        } catch (error) {
          if (refusedUrl(error)) throw unreachable(this);
          throw new NodeApiError(this.getNode(), error as JsonObject, billingHelp(error));
        }

        for (const warning of created.warnings ?? []) this.logger.warn(`Jobo: ${warning.message}`);
        if (testing && created.matched_last_7_days === 0) {
          throw new NodeOperationError(this.getNode(), "No jobs indexed in the last 7 days match these filters", {
            description: [
              "There is nothing to test with. Broaden the filters, or activate the workflow and wait for the first match.",
              ...(created.warnings ?? []).map((warning) => warning.message),
            ].join(" "),
          });
        }

        const saved = this.getWorkflowStaticData("node") as Registration;
        saved.webhookId = created.id;
        saved.secret = created.signing_secret;
        saved.registered = JSON.stringify(wanted);
        this.logger.info(
          `Jobo: webhook registered; ${created.matched_last_7_days} matching job(s) were indexed in the last 7 days`,
        );
        return true;
      },

      async delete(this: IHookFunctions): Promise<boolean> {
        const saved = this.getWorkflowStaticData("node") as Registration;
        if (!saved.webhookId) return true;
        try {
          await (await joboClient(this)).deleteWebhook(saved.webhookId);
        } catch (error) {
          // n8n returns 404 for deactivated webhooks. Never log the callback or exception.
          this.logger.warn("Jobo: could not remove the webhook.");
          return false;
        }
        delete saved.webhookId;
        delete saved.secret;
        delete saved.registered;
        return true;
      },
    },
  };

  async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
    const saved = this.getWorkflowStaticData("node") as Registration;
    const delivery = verifiedDelivery(this, saved);
    if (!delivery) {
      const response = this.getResponseObject();
      response.status(401).json({ message: "Invalid signature" });
      return { noWebhookResponse: true };
    }

    const seen = saved.deliveries ?? [];
    if (seen.includes(delivery.delivery_id)) return { webhookResponse: { duplicate: true } };
    saved.deliveries = [...seen, delivery.delivery_id].slice(-REMEMBERED_DELIVERIES);

    return { workflowData: [delivery.jobs.map((job) => ({ json: job as unknown as IDataObject }))] };
  }
}

/** The registration the node's settings ask for. */
function registration(ctx: IHookFunctions): CreateJobWebhookRequest {
  const options = ctx.getNodeParameter("options", {}) as Record<string, unknown>;
  const filters = buildSearchFilters({
    ...searchInputs((name, fallback) => ctx.getNodeParameter(name, fallback)),
    options: { description_format: options.description_format },
  });
  const fields = includeFields(options);
  const name = ctx.getWorkflow().name?.trim().slice(0, 200);
  return {
    url: ctx.getNodeWebhookUrl("default") ?? "",
    ...(name ? { name } : {}),
    filters: toJobSearchBody(filters, fields ? { include_fields: fields } : {}),
    max_jobs_per_day: ctx.getNodeParameter("maxJobsPerDay", DEFAULT_MAX_JOBS_PER_DAY) as number,
  };
}

/** Catches what needs no lookup. The API looks the host up and refuses the rest. */
function isPublic(url: string): boolean {
  return /^https:\/\/(?!localhost|127\.|\[)[^/:]+(:443)?(\/|$)/i.test(url);
}

function refusedUrl(error: unknown): boolean {
  if (!(error instanceof JoboApiError) || error.status !== 400) return false;
  const errors = (error.body as { errors?: Record<string, unknown> } | null)?.errors;
  return errors != null && "url" in errors;
}

function unreachable(ctx: IHookFunctions): NodeOperationError {
  return new NodeOperationError(ctx.getNode(), "Jobo cannot reach this n8n", {
    description:
      "Jobo needs a public HTTPS webhook address. " +
      "Use the Jobo Trigger node instead, which polls and needs no public address. " +
      "If your n8n does have one, set it in the WEBHOOK_URL environment variable and restart n8n.",
  });
}

function billingHelp(error: unknown): { message: string; description: string } | undefined {
  if (!(error instanceof JoboApiError) || error.status !== 402) return undefined;
  return {
    message: "Jobo wallet balance too low",
    description: "Top up your wallet at https://enterprise.jobo.world/credits?src=n8n.",
  };
}

/** Reject stale or misrouted events even when the body has a valid signature. */
function verifiedDelivery(ctx: IWebhookFunctions, saved: Registration): JobWebhookDelivery | undefined {
  const headers = ctx.getHeaderData();
  const body = ctx.getRequestObject().rawBody as Buffer | undefined;
  const id = headers["x-jobo-webhook-id"];
  const timestamp = headers["x-jobo-webhook-timestamp"];
  const signatures = headers["x-jobo-webhook-signature"];
  if (!saved.secret || !saved.webhookId || !body || typeof signatures !== "string" ||
      typeof id !== "string" || !id || typeof timestamp !== "string" || !/^\d{10}$/.test(timestamp)) return;
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp)) > 300) return;

  const expected = createHmac("sha256", saved.secret).update(`${id}.${timestamp}.`).update(body).digest();
  const valid = signatures.split(",").some((part) => {
    const hex = /^v1=([a-f0-9]{64})$/i.exec(part.trim())?.[1];
    return !!hex && timingSafeEqual(Buffer.from(hex, "hex"), expected);
  });
  if (!valid) return;
  try {
    const delivery = JSON.parse(body.toString("utf8")) as JobWebhookDelivery;
    if (delivery?.delivery_id === id && delivery.event === "jobs.new" && delivery.webhook?.id === saved.webhookId
        && Array.isArray(delivery.jobs) && delivery.jobs.length && delivery.jobs.every(job => job?.id)) return delivery;
  } catch {
    // Never include webhook data in an error response.
  }
  return;
}
