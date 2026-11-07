export interface AlertResult {
  spike: Array<{ category: string; thisWeek: number; lastWeek: number; status: string }>;
  quota: { modelCalls: number; limit: number; remaining: number; pctUsed: number };
  summary: { period: string; total: number; g1: number; g2: number; pctSaved: number };
}

type Row = Record<string, string>;

/** Split `psql -A -F'|'` output into tables keyed by section name; each row is keyed by its header column. */
function tables(output: string): Map<string, Row[]> {
  const out = new Map<string, Row[]>();
  let name: string | null = null;
  let header: string[] | null = null;
  for (const raw of output.split("\n")) {
    const line = raw.trim();
    const section = /^=== (.+?) ===$/.exec(line);
    if (section) {
      name = section[1];
      header = null;
      out.set(name, []);
    } else if (!name || line === "" || /^\(\d+ rows?\)$/.test(line)) {
      continue;
    } else if (!header) {
      header = line.split("|");
    } else {
      const cells = line.split("|");
      out.get(name)!.push(Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])));
    }
  }
  return out;
}

const find = (t: Map<string, Row[]>, prefix: string): Row[] => [...t].find(([k]) => k.startsWith(prefix))?.[1] ?? [];

export function parseOutput(output: string): AlertResult {
  const t = tables(output);
  const s = find(t, "WEEKLY SUMMARY")[0];
  const q = find(t, "MODEL QUOTA")[0];
  return {
    summary: {
      period: s?.period ?? "",
      total: Number(s?.total_messages) || 0,
      g1: Number(s?.g1_caught) || 0,
      g2: Number(s?.g2_caught) || 0,
      pctSaved: Number(s?.pct_saved_quota) || 0,
    },
    spike: find(t, "GAP CATEGORY SPIKE").map((r) => ({
      category: r.category,
      thisWeek: Number(r.this_week) || 0,
      lastWeek: Number(r.last_week) || 0,
      status: r.status,
    })),
    quota: {
      modelCalls: Number(q?.model_calls) || 0,
      limit: Number(q?.monthly_limit) || 0,
      remaining: Number(q?.remaining) || 0,
      pctUsed: Number(q?.pct_used) || 0,
    },
  };
}

const rise = (now: number, before: number) => (before === 0 ? "baru (minggu lalu 0)" : `naik ${Math.round(((now - before) / before) * 100)}%`);

/** Alerts, or an "ok" digest when nothing crossed a threshold, so a quiet day differs from a script that did not run. */
export function buildAlert(data: AlertResult): { title: string; description: string; color: number; alert: boolean } {
  const alerts: string[] = [];
  const spiked = data.spike.filter((s) => s.status.includes("SPIKE"));
  if (spiked.length > 0) {
    alerts.push(
      `**⚠️ Lonjakan Kategori Gap**\n${spiked.map((s) => `- \`${s.category}\`: ${s.thisWeek} (minggu ini) vs ${s.lastWeek} (minggu lalu), ${rise(s.thisWeek, s.lastWeek)}`).join("\n")}`,
    );
  }
  if (data.quota.pctUsed >= 80) {
    alerts.push(`**⚠️ Kuota Model Menipis**\n${data.quota.modelCalls} / ${data.quota.limit} panggilan (${data.quota.pctUsed}%), sisa ${data.quota.remaining}`);
  }
  if (data.summary.total > 0) {
    const g2Pct = (data.summary.g2 / data.summary.total) * 100;
    if (g2Pct > 20) {
      alerts.push(`**ℹ️ G2 Tinggi**\n${data.summary.g2} / ${data.summary.total} pesan (${g2Pct.toFixed(1)}%) tertangkap di G2 (model), pertimbangkan tambah pattern G1`);
    }
  }
  if (alerts.length > 0) return { title: "🚨 Guardrail Alert", description: alerts.join("\n\n"), color: 0xf59e0b, alert: true };
  const s = data.summary;
  return {
    title: "✅ Guardrail harian",
    description: `Tidak ada alert. ${s.period}: ${s.total} pesan, G1 ${s.g1}, G2 ${s.g2}. Kuota model ${data.quota.pctUsed}%.`,
    color: 0x22c55e,
    alert: false,
  };
}
