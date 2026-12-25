import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { NodeOperationError } from "n8n-workflow";

import { JoboWebhookTrigger } from "../nodes/Jobo/JoboWebhookTrigger.node";
import { hookContext, job, type Handler } from "./fakes";

vi.mock("n8n-workflow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("n8n-workflow")>()),
  sleep: vi.fn(async () => undefined),
}));

const node = new JoboWebhookTrigger();
const hooks = node.webhookMethods.default;
const PARAMS = { filters: { q: "nurse", exclude_skills: [] }, maxJobsPerDay: 100 };
const SECRET = "whsec_test";
const created = (overrides: Record<string, unknown> = {}) => ({
  status: 201,
  body: { id: "w1", signing_secret: SECRET, matched_last_7_days: 4, warnings: [], ...overrides },
});

async function failure(promise: Promise<unknown>): Promise<NodeOperationError> {
  return promise.then(
    () => { throw new Error("expected a failure"); },
    (error: NodeOperationError) => error,
  );
}

describe("Jobo Webhook Trigger: activating", () => {
  it("registers the workflow's URL and filters, and keeps the id and secret", async () => {
    const { ctx, requests, staticData } = hookContext({ params: PARAMS, handler: () => created() });

    expect(await hooks.checkExists.call(ctx)).toBe(false);
    expect(await hooks.create.call(ctx)).toBe(true);

    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: "POST", path: "/api/webhooks" });
    expect(requests[0]!.body).toEqual({
      url: "https://n8n.example.com/webhook/abc",
      name: "Nurses to Slack",
      filters: { queries: ["nurse"] },
      max_jobs_per_day: 100,
    });
    expect(staticData).toMatchObject({ webhookId: "w1", secret: SECRET });
  });

  it("keeps a registration that still stands, and renews one that was edited, disabled or deleted", async () => {
    const staticData: Record<string, unknown> = {};
    const context = (handler: Handler, params: Record<string, unknown> = PARAMS) =>
      hookContext({ params, handler, staticData }).ctx;
    await hooks.create.call(context(() => created()));

    expect(await hooks.checkExists.call(context(() => ({ body: { status: "failing" } })))).toBe(true);
    expect(await hooks.checkExists.call(context(() => ({ body: { status: "disabled" } })))).toBe(false);
    expect(await hooks.checkExists.call(context(() => ({ status: 404 })))).toBe(false);
    expect(await hooks.checkExists.call(context(() => ({ body: { status: "active" } }), { ...PARAMS, maxJobsPerDay: 5 }))).toBe(false);
  });

  it.each(["http://localhost:5678/webhook/abc", "https://localhost/webhook/abc", "https://n8n.example.com:5678/webhook/abc", ""])(
    "says Jobo cannot reach %s and names the node that needs no address",
    async (url) => {
      const { ctx, requests } = hookContext({ params: PARAMS, url, handler: () => created() });
      const error = await failure(hooks.create.call(ctx));
      expect(error.message).toBe("Jobo cannot reach this n8n");
      expect(error.description).toContain("Jobo Trigger");
      expect(requests).toHaveLength(0);
    },
  );

  it("says the same when Jobo finds the host on a private network", async () => {
    const { ctx } = hookContext({ params: PARAMS, handler: () => ({ status: 400, body: { errors: { url: ["private"] } } }) });
    expect((await failure(hooks.create.call(ctx))).message).toBe("Jobo cannot reach this n8n");
  });

  it("logs a filter value that matched nothing", async () => {
    const { ctx, logged } = hookContext({
      params: PARAMS,
      handler: () => created({ warnings: [{ code: "x", message: "No company matched acmee.com." }] }),
    });
    await hooks.create.call(ctx);
    expect(logged.warn).toEqual(["Jobo: No company matched acmee.com."]);
  });
});

describe("Jobo Webhook Trigger: testing and deactivating", () => {
  it("asks for real jobs at once when a workflow is under test", async () => {
    const { ctx, requests } = hookContext({ mode: "manual", params: PARAMS, handler: () => created() });
    await hooks.create.call(ctx);
    expect(requests[0]!.body).toMatchObject({ send_recent: 3 });
  });

  it("ends a test nothing would arrive for, and removes its webhook", async () => {
    const { ctx, requests, staticData } = hookContext({
      mode: "manual",
      params: PARAMS,
      handler: (req) => (req.method === "DELETE" ? { status: 204 } : created({ matched_last_7_days: 0 })),
    });
    const error = await failure(hooks.create.call(ctx));
    expect(error.message).toContain("last 7 days");
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual(["POST /api/webhooks", "DELETE /api/webhooks/w1"]);
    expect(staticData).toEqual({});
  });

  it("removes the webhook, and lets the workflow stop when Jobo cannot be reached", async () => {
    const staticData: Record<string, unknown> = { webhookId: "w1", secret: SECRET, registered: "{}", deliveries: ["d1"] };
    const down = hookContext({ params: PARAMS, staticData, handler: () => ({ status: 500 }) });
    expect(await hooks.delete.call(down.ctx)).toBe(false);
    expect(staticData.webhookId).toBe("w1");

    const up = hookContext({ params: PARAMS, staticData, handler: () => ({ status: 204 }) });
    expect(await hooks.delete.call(up.ctx)).toBe(true);
    expect(staticData).toEqual({ deliveries: ["d1"] });
  });
});

describe("Jobo Webhook Trigger: receiving", () => {
  const body = (deliveryId = "d1") => JSON.stringify({
    delivery_id: deliveryId, event: "jobs.new", webhook: { id: "w1", name: null }, jobs: [job("a"), job("b")],
  });

  async function receive(raw: string, staticData: Record<string, unknown>, signature?: string, seconds = Math.floor(Date.now() / 1000)) {
    const id = JSON.parse(raw).delivery_id;
    const sent = signature ?? `v1=${createHmac("sha256", SECRET).update(`${id}.${seconds}.${raw}`).digest("hex")}`;
    const answered: number[] = [];
    const response = { status(code: number) { answered.push(code); return this; }, json: () => undefined };
    const result = await node.webhook.call({
      getWorkflowStaticData: () => staticData,
      getHeaderData: () => ({
        "x-jobo-webhook-id": id, "x-jobo-webhook-timestamp": String(seconds), "x-jobo-webhook-signature": sent,
      }),
      getRequestObject: () => ({ rawBody: Buffer.from(raw) }),
      getResponseObject: () => response,
      getBodyData: () => JSON.parse(raw),
    } as never);
    return { result, answered };
  }

  it("emits one item per job, and drops a repeated delivery", async () => {
    const staticData: Record<string, unknown> = { secret: SECRET, webhookId: "w1" };
    expect((await receive(body(), staticData)).result.workflowData).toEqual([[{ json: job("a") }, { json: job("b") }]]);
    expect((await receive(body(), staticData)).result.workflowData).toBeUndefined();
    expect((await receive(body("d2"), staticData)).result.workflowData).toHaveLength(1);
  });

  it("rejects a stale signature and a different subscription", async () => {
    const saved = { secret: SECRET, webhookId: "w1" };
    expect((await receive(body(), saved, undefined, Math.floor(Date.now() / 1000) - 310)).answered).toEqual([401]);
    expect((await receive(body(), { ...saved, webhookId: "w2" })).answered).toEqual([401]);
  });

  it("refuses a body it cannot prove came from Jobo", async () => {
    const otherBody = `v1=${createHmac("sha256", SECRET).update(`d1.1766570000.{}`).digest("hex")}`;
    for (const [data, signature] of [[{ secret: SECRET }, otherBody], [{ secret: SECRET }, "v1=zz"], [{ secret: "other" }, undefined], [{}, undefined]] as const) {
      const { result, answered } = await receive(body(), { webhookId: "w1", ...data }, signature);
      expect(result).toEqual({ noWebhookResponse: true });
      expect(answered).toEqual([401]);
    }
  });
});
