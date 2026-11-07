#!/usr/bin/env tsx
/**
 * Guardrail Daily Alert - ROB-09j
 * 
 * Run: npm run guardrail:alert
 * Env: DISCORD_WEBHOOK_URL, DATABASE_URL
 */
import { exec } from "node:child_process";
import { promisify } from "node:util";

const execAsync = promisify(exec);

const WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const DRY_RUN = process.argv.includes("--dry-run");

if (!WEBHOOK_URL && !DRY_RUN) {
  console.error("❌ DISCORD_WEBHOOK_URL not set");
  process.exit(1);
}

interface AlertResult {
  spike: Array<{ category: string; thisWeek: number; lastWeek: number; pctThis: number; status: string }>;
  quota: { modelCalls: number; limit: number; remaining: number; pctUsed: number };
  summary: { total: number; g1: number; g2: number; pctSaved: number };
}

async function runQuery(): Promise<string> {
  if (DRY_RUN) {
    return `=== WEEKLY SUMMARY (last 7 days) ===
 total_messages | g1_caught | g2_caught | pct_saved_quota 
----------------+-----------+-----------+-----------------
           1200 |       600 |       600 |            50.0

=== TOP CATEGORIES (last 7 days) ===
   category    | layer  | count |  pct  
---------------+--------+-------+-------
 complaint     | reader |   300 |  25.0
 unclear       | reader |   200 |  16.7
 abuse         | pre    |   150 |  12.5

=== GAP CATEGORY SPIKE CHECK (this week vs last week) ===
   category        | this_week | last_week | pct_this | pct_last |  status   
-------------------+-----------+-----------+----------+----------+-----------
 complaint         |       300 |        50 |     25.0 |      5.0 | ⚠️  SPIKE
 sensitive_advice  |        80 |        70 |      6.7 |      7.0 | ✓
 off_topic         |        20 |        15 |      1.7 |      1.5 | ✓

=== MODEL QUOTA (current month) ===
 model_calls | monthly_limit | remaining | pct_used 
-------------+---------------+-----------+----------
        8500 |         10000 |      1500 |     85.0`;
  }

  const { stdout } = await execAsync(`psql "$DATABASE_URL" -f scripts/guardrail-alert.sql`);
  return stdout;
}

function parseOutput(output: string): AlertResult {
  const lines = output.split("\n");
  const result: AlertResult = {
    spike: [],
    quota: { modelCalls: 0, limit: 10000, remaining: 10000, pctUsed: 0 },
    summary: { total: 0, g1: 0, g2: 0, pctSaved: 0 },
  };

  let section: "summary" | "spike" | "quota" | null = null;

  for (const line of lines) {
    if (line.includes("WEEKLY SUMMARY")) section = "summary";
    else if (line.includes("GAP CATEGORY SPIKE")) section = "spike";
    else if (line.includes("MODEL QUOTA")) section = "quota";
    else if (line.trim() === "" || line.includes("===") || line.includes("---")) continue;

    if (section === "summary" && /\d/.test(line)) {
      const parts = line.trim().split("|").map((s) => s.trim());
      if (parts.length >= 4) {
        result.summary.total = parseInt(parts[0]) || 0;
        result.summary.g1 = parseInt(parts[1]) || 0;
        result.summary.g2 = parseInt(parts[2]) || 0;
        result.summary.pctSaved = parseFloat(parts[3]) || 0;
      }
    } else if (section === "spike" && /\d/.test(line) && !line.includes("category")) {
      const parts = line.trim().split("|").map((s) => s.trim());
      if (parts.length >= 6) {
        result.spike.push({
          category: parts[0],
          thisWeek: parseInt(parts[1]) || 0,
          lastWeek: parseInt(parts[2]) || 0,
          pctThis: parseFloat(parts[3]) || 0,
          status: parts[5],
        });
      }
    } else if (section === "quota" && /\d/.test(line)) {
      const parts = line.trim().split("|").map((s) => s.trim());
      if (parts.length >= 4) {
        result.quota.modelCalls = parseInt(parts[0]) || 0;
        result.quota.limit = parseInt(parts[1]) || 10000;
        result.quota.remaining = parseInt(parts[2]) || 0;
        result.quota.pctUsed = parseFloat(parts[3]) || 0;
      }
    }
  }

  return result;
}

function buildAlert(data: AlertResult): { title: string; description: string; color: number } | null {
  const alerts: string[] = [];

  // Check spike
  const spiked = data.spike.filter((s) => s.status.includes("SPIKE"));
  if (spiked.length > 0) {
    alerts.push(
      `**⚠️  Lonjakan Kategori Gap**\n${spiked.map((s) => `- \`${s.category}\`: ${s.thisWeek} (minggu ini) vs ${s.lastWeek} (minggu lalu) — naik ${Math.round(((s.thisWeek - s.lastWeek) / s.lastWeek) * 100)}%`).join("\n")}`,
    );
  }

  // Check quota
  if (data.quota.pctUsed >= 80) {
    alerts.push(
      `**⚠️  Model Quota Menipis**\n${data.quota.modelCalls} / ${data.quota.limit} calls (${data.quota.pctUsed}% used) — sisa ${data.quota.remaining} calls`,
    );
  }

  // Check G2 dominance
  if (data.summary.g2 > 0 && data.summary.total > 0) {
    const g2Pct = (data.summary.g2 / data.summary.total) * 100;
    if (g2Pct > 20) {
      alerts.push(`**ℹ️  G2 Tinggi**\n${data.summary.g2} / ${data.summary.total} pesan (${g2Pct.toFixed(1)}%) tertangkap di G2 (model) — pertimbangkan tambah pattern G1`);
    }
  }

  if (alerts.length === 0) return null;

  return {
    title: "🚨 Guardrail Alert",
    description: alerts.join("\n\n"),
    color: 0xf59e0b, // amber
  };
}

async function sendDiscord(embed: { title: string; description: string; color: number }) {
  if (DRY_RUN) {
    console.log("[DRY RUN] Would send to Discord:");
    console.log(JSON.stringify(embed, null, 2));
    return;
  }

  const payload = {
    embeds: [{ ...embed, timestamp: new Date().toISOString() }],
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

  if (alert) {
    console.log("🚨 Alert triggered, sending to Discord...");
    await sendDiscord(alert);
    console.log("✅ Alert sent");
  } else {
    console.log("✅ No alert needed (all thresholds OK)");
  }
}

main().catch((err) => {
  console.error("❌ Error:", err);
  process.exit(1);
});
