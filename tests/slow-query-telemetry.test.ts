import { createQueryId, type PluginTransformResultArgs, type RootOperationNode } from "kysely";
import { afterEach, describe, expect, it } from "vitest";
import { createSlowQueryTelemetryPlugin } from "@/server/telemetry/slow-query";
import { recordTelemetry, stopRecordingTelemetry } from "@/server/telemetry/posthog";

const node = (kind: string) => ({ kind }) as unknown as RootOperationNode;

describe("slow query telemetry", () => {
  afterEach(() => stopRecordingTelemetry());

  it("records only operation and duration for queries above the threshold", async () => {
    const events = recordTelemetry();
    let time = 100;
    const plugin = createSlowQueryTelemetryPlugin(500, () => time);
    const queryId = createQueryId();
    plugin.transformQuery({ queryId, node: node("SelectQueryNode") });
    time = 720;
    await plugin.transformResult({ queryId, result: { rows: [] } } as PluginTransformResultArgs);

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      event: "platform.database_query_slow",
      distinctId: "system:database",
      properties: { operation: "select", duration_ms: 620, service: "platform", $process_person_profile: false },
    });
    expect(JSON.stringify(events[0])).not.toMatch(/sql|parameter|value|row/i);
  });

  it("does not emit telemetry below the threshold", async () => {
    const events = recordTelemetry();
    let time = 100;
    const plugin = createSlowQueryTelemetryPlugin(500, () => time);
    const queryId = createQueryId();
    plugin.transformQuery({ queryId, node: node("UpdateQueryNode") });
    time = 599;
    await plugin.transformResult({ queryId, result: { rows: [] } } as PluginTransformResultArgs);
    expect(events).toEqual([]);
  });
});
