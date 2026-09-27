import type { Integration } from "@/lib/marketing/content";

/** An integration's name as a wordmark chip, with its status when it isn't live yet. */
export function IntegrationChip({ integration, statusLabel }: { integration: Integration; statusLabel: string }) {
  return (
    <span className={`integration-chip integration-chip--${integration.category}`} data-status={integration.status}>
      <b>{integration.name}</b>
      {integration.status === "soon" ? <small>{statusLabel}</small> : null}
    </span>
  );
}
