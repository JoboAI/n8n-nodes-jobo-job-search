import { describe, expect, it } from "vitest";
import type { INodeProperties, INodePropertyCollection } from "n8n-workflow";

import { Jobo } from "../nodes/Jobo/Jobo.node";
import { JoboTrigger } from "../nodes/Jobo/JoboTrigger.node";
import { JoboWebhookTrigger } from "../nodes/Jobo/JoboWebhookTrigger.node";
import { JoboHiringSignalTrigger } from "../nodes/Jobo/JoboHiringSignalTrigger.node";
import joboCodex from "../nodes/Jobo/Jobo.node.json";
import triggerCodex from "../nodes/Jobo/JoboTrigger.node.json";
import webhookCodex from "../nodes/Jobo/JoboWebhookTrigger.node.json";
import signalCodex from "../nodes/Jobo/JoboHiringSignalTrigger.node.json";

const nodes = [
  { node: new Jobo(), codex: joboCodex, fields: ["q", "location", "expiredSince", "signalSort"] },
  { node: new JoboTrigger(), codex: triggerCodex, fields: ["q", "location", "minIntervalMinutes"] },
  { node: new JoboWebhookTrigger(), codex: webhookCodex, fields: [] },
  { node: new JoboHiringSignalTrigger(), codex: signalCodex, fields: ["minIntervalMinutes", "maxSignalsPerPoll"] },
];

for (const { node, codex, fields } of nodes) {
  const { properties, defaultVersion, version, displayName } = node.description;
  describe(displayName, () => {
    it("keeps optional inputs in collections and the original keys hidden for saved workflows", () => {
      const inputs = properties.flatMap((p) => {
        if (p.type === "collection") return p.options as INodeProperties[];
        if (p.type === "fixedCollection") return (p.options as INodePropertyCollection[]).flatMap((g) => g.values);
        return [];
      });
      for (const name of fields) {
        expect(properties.filter((p) => p.name === name)).toMatchObject([{ type: "hidden" }]);
        const matches = inputs.filter((p) => p.name === name);
        expect(matches.length, name).toBeGreaterThan(0);
        for (const match of matches) expect(match.required, name).not.toBe(true);
      }
    });

    it("keeps rendered hints within 120 characters and the codex in sync with the default version", () => {
      for (const p of properties) expect(p.hint?.length ?? 0, p.name).toBeLessThanOrEqual(120);
      expect(codex.nodeVersion).toBe(`${defaultVersion ?? version}.0`);
    });
  });
}
