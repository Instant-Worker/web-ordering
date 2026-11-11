import { performance } from "node:perf_hooks";
import type { KyselyPlugin, PluginTransformQueryArgs, PluginTransformResultArgs, QueryResult, RootOperationNode, UnknownRow } from "kysely";
import { systemActor, trackServer } from "./posthog";

const starts = new WeakMap<PluginTransformQueryArgs["queryId"], { at: number; operation: "select" | "insert" | "update" | "delete" | "other" }>();

function operationOf(node: RootOperationNode): "select" | "insert" | "update" | "delete" | "other" {
  switch (node.kind) {
    case "SelectQueryNode": return "select";
    case "InsertQueryNode": return "insert";
    case "UpdateQueryNode": return "update";
    case "DeleteQueryNode": return "delete";
    default: return "other";
  }
}

/** Records only aggregate duration and operation for queries over the threshold; SQL and values stay local. */
export function createSlowQueryTelemetryPlugin(thresholdMs = 500, now: () => number = () => performance.now()): KyselyPlugin {
  return {
    transformQuery({ node, queryId }) {
      starts.set(queryId, { at: now(), operation: operationOf(node) });
      return node;
    },
    async transformResult({ queryId, result }: PluginTransformResultArgs): Promise<QueryResult<UnknownRow>> {
      const started = starts.get(queryId);
      starts.delete(queryId);
      if (started) {
        const duration = Math.round(now() - started.at);
        if (duration >= thresholdMs) {
          trackServer("platform.database_query_slow", { operation: started.operation, duration_ms: duration }, systemActor("database"));
        }
      }
      return result;
    },
  };
}
