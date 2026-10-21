import type { CSSProperties } from "react";
import { stampProgress } from "@/server/crm/labels";
import { formatNumber } from "./format";

/*
 * The loyalty numbers on Studio's customer list, its side panel and the customer page, by mode. A stamp
 * programme shows the live stamps (the number the guest card draws) and no levels, because a stamp has
 * no multiplier (#405, #574). Points mode shows the level and the points balance as before.
 */

export function ListLoyaltyHead({ stampMode }: { stampMode: boolean }) {
  return (
    <>
      {stampMode ? null : <th scope="col">Level</th>}
      <th scope="col" className="crm-num">
        {stampMode ? "Stempel" : "Poin"}
      </th>
    </>
  );
}

export function ListLoyaltyCells({ stampMode, tierName, tierColor, count }: { stampMode: boolean; tierName: string | null; tierColor: string | null; count: number }) {
  return (
    <>
      {stampMode ? null : <td>{tierName && <span className="crm-chip" style={{ "--chip": tierColor ?? undefined } as CSSProperties}>{tierName}</span>}</td>}
      <td className="crm-num">{formatNumber(count)}</td>
    </>
  );
}

export function PanelLoyaltyFacts({ stampMode, tier, count }: { stampMode: boolean; tier: { name: string; color: string } | null; count: number }) {
  return (
    <>
      {stampMode ? null : (
        <div>
          <dt>Level</dt>
          <dd>{tier ? <span className="crm-chip" style={{ "--chip": tier.color } as CSSProperties}>{tier.name}</span> : "Belum ada"}</dd>
        </div>
      )}
      <div>
        <dt>{stampMode ? "Stempel" : "Poin"}</dt>
        <dd>{formatNumber(count)}</dd>
      </div>
    </>
  );
}

/** "Stempel 4 dari 9" on the customer page, from the live stamps. */
export function StampProgress({ live, perCard }: { live: number; perCard: number }) {
  return <strong>{stampProgress(live, perCard)}</strong>;
}
