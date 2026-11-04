const NUMBER_EVENT_SOURCES: Record<string, string> = {
  order_create: "ditempelkan saat pesanan dibuat",
  lookup: "ditempelkan lewat pencarian",
  receipt: "ditempelkan lewat struk",
  proof: "diganti lewat verifikasi",
};

export interface TimelineItem {
  id: string;
  at: Date;
  label: string;
  actor: string;
  note: string | null;
  previousPhone: string | null;
}

interface StatusChange {
  id: string;
  at: Date;
  toStatus: string;
  actorName: string | null;
  actorType: string;
  note: string | null;
}

interface NumberEvent {
  seq: string;
  source: string;
  phoneMasked: string | null;
  previousPhoneMasked: string | null;
  actorName: string | null;
  deviceCode: string | null;
  at: Date;
}

/**
 * Status changes and number events of one order as one list, oldest first (#623). Both kinds carry the same
 * fields so the page reads them without narrowing; a number event written before migration 0099 has no
 * masked number and says so instead of printing "null".
 */
export function orderTimeline(input: {
  history: StatusChange[];
  numberEvents: NumberEvent[];
  statusLabel: (status: string) => string;
  actorLabel: (type: string) => string | undefined;
}): TimelineItem[] {
  const items: TimelineItem[] = [
    ...input.history.map((h) => ({
      id: `status-${h.id}`,
      at: h.at,
      label: input.statusLabel(h.toStatus),
      actor: h.actorName ?? input.actorLabel(h.actorType) ?? h.actorType,
      note: h.note,
      previousPhone: null,
    })),
    ...input.numberEvents.map((e) => ({
      id: `number-${e.seq}`,
      at: e.at,
      label: `Nomor ${e.phoneMasked ?? "tidak tercatat"} ${NUMBER_EVENT_SOURCES[e.source] ?? e.source}`,
      actor: e.actorName ?? `Perangkat ${e.deviceCode ?? "?"}`,
      note: null,
      previousPhone: e.previousPhoneMasked,
    })),
  ];
  return items.sort((a, b) => a.at.getTime() - b.at.getTime());
}
