import type { CardId } from "./persona-cards";

/*
 * A group is a set of agents asked the same question at once, each answering with its own job, its own tools
 * and its own quota (AGT-12). The list lives in this browser only: a group is a shortcut for one person's
 * screen, not a shared setting, so it needs no table and no permission of its own. Clearing the browser
 * forgets the groups, and that is stated on the screen rather than hidden here.
 */

export interface AgentGroup {
  id: string;
  name: string;
  personas: CardId[];
}

export const GROUPS_KEY = "servana:agent-groups";
export const GROUP_MIN = 2;
export const GROUP_MAX = 4;

const EMPTY: AgentGroup[] = [];
const listeners = new Set<() => void>();
/** The last list read or written, and the raw text it came from, so a snapshot is the same object until the text changes. */
let cache: AgentGroup[] | null = null;
let cacheRaw: string | null = null;

export function readGroups(): AgentGroup[] {
  if (typeof window === "undefined") return EMPTY;
  try {
    const raw = JSON.parse(window.localStorage.getItem(GROUPS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(raw)) return EMPTY;
    return raw.filter(
      (g): g is AgentGroup =>
        !!g && typeof g === "object" && typeof (g as AgentGroup).id === "string" && typeof (g as AgentGroup).name === "string" && Array.isArray((g as AgentGroup).personas),
    );
  } catch {
    return EMPTY;
  }
}

export function writeGroups(groups: AgentGroup[]): void {
  cache = groups;
  cacheRaw = JSON.stringify(groups);
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(GROUPS_KEY, cacheRaw);
    } catch {
      // A full or blocked storage costs the groups, never the page.
    }
  }
  for (const listener of listeners) listener();
}

/** For `useSyncExternalStore`: the list as it is now, the same object until the stored text changes. */
export function groupsSnapshot(): AgentGroup[] {
  let raw: string | null = null;
  try {
    raw = typeof window === "undefined" ? null : window.localStorage.getItem(GROUPS_KEY);
  } catch {
    // A browser that blocks storage has no groups, and that is not an error to show.
  }
  if (cache === null || raw !== cacheRaw) {
    cache = readGroups();
    cacheRaw = raw;
  }
  return cache;
}

/** The server has no storage, so it draws the empty state and the browser fills it in after hydration. */
export function groupsServerSnapshot(): AgentGroup[] {
  return EMPTY;
}

export function subscribeGroups(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function newGroupId(): string {
  return `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

/** Drops ids that are no longer allowed and duplicates, so a group never names an agent this login cannot ask. */
export function cleanPersonas(personas: readonly string[], allowed: readonly CardId[]): CardId[] {
  const seen = new Set<CardId>();
  for (const id of personas) {
    const card = id as CardId;
    if (card !== "auto" && allowed.includes(card)) seen.add(card);
  }
  return [...seen].slice(0, GROUP_MAX);
}
