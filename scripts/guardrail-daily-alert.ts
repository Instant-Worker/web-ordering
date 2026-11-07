#!/usr/bin/env tsx
/**
 * Guardrail Daily Alert - ROB-09j
 * 
 * Run: npm run guardrail:alert
 * Env: DISCORD_WEBHOOK_URL, DATABASE_URL (both required outside --dry-run)
 */
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildAlert, parseOutput } from "./guardrail-alert-lib";

const execFileAsync = promisify(execFile);
const SQL_FILE = fileURLToPath(new URL("./guardrail-alert.sql", import.meta.url));

const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const DRY_RUN = process.argv.includes("--dry-run");
const DATABASE_URL = process.env.DATABASE_URL;

if (!WEBHOOK_URL && !DRY_RUN) {
  console.error("❌ DISCORD_WEBHOOK_URL not set");
  process.exit(1);
}
if (!DATABASE_URL && !DRY_RUN) {
  console.error("❌ DATABASE_URL not set");
  process.exit(1);
}

async function runQuery(): Promise<string> {
  if (DRY_RUN) {
    return `=== WEEKLY SUMMARY ===
period|total_messages|g1_caught|g2_caught|pct_saved_quota
2026-10-31 to 2026-11-06|1200|600|600|50.0
(1 row)

=== TOP CATEGORIES (last 7 days) ===
category|layer|count|pct
complaint|reader|300|25.0
(1 row)

=== GAP CATEGORY SPIKE CHECK (this week vs last week) ===
category|this_week|last_week|pct_this|pct_last|status
complaint|300|50|25.0|5.0|⚠️  SPIKE
off_topic|20|0|1.7||✓
(2 rows)

=== MODEL QUOTA (current month) ===
model_calls|monthly_limit|remaining|pct_used
4250|5000|750|85.0
(1 row)`;
  }

  const { stdout } = await execFileAsync("psql", [DATABASE_URL!, "-v", "ON_ERROR_STOP=1", "-A", "-F", "|", "-f", SQL_FILE]);
  if (!stdout.trim()) throw new Error("psql returned no output");
  return stdout;
}

async function sendDiscord({ title, description, color }: ReturnType<typeof buildAlert>) {
  if (DRY_RUN) {
    console.log("[DRY RUN] Would send to Discord:");
    console.log(JSON.stringify({ title, description, color }, null, 2));
    return;
  }

  const payload = {
    embeds: [{ title, description, color, timestamp: new Date().toISOString() }],
  };

  const response = await fetch(WEBHOOK_URL!, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`Discord webhook failed: ${response.status} ${await response.text()}`);
  }
}

async function main() {
  console.log("🔍 Running guardrail alert query...");
  const output = await runQuery();
  const data = parseOutput(output);

  console.log("📊 Summary:");
  console.log(`  Total: ${data.summary.total}, G1: ${data.summary.g1}, G2: ${data.summary.g2}, Saved: ${data.summary.pctSaved}%`);
  console.log(`  Quota: ${data.quota.modelCalls} / ${data.quota.limit} (${data.quota.pctUsed}%)`);
  console.log(`  Spikes: ${data.spike.filter((s) => s.status.includes("SPIKE")).length}`);

  const alert = buildAlert(data);
  console.log(alert.alert ? "🚨 Alert triggered, sending to Discord..." : "✅ No alert, sending daily digest...");
  await sendDiscord(alert);
  console.log("✅ Sent");
}

main().catch((err) => {
  console.error("❌ Error:", err);
  process.exit(1);
});
