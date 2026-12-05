import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  clearFolioHistoryForTab,
  clearFolioHistoryState,
  clearFolioRestoration,
} from "#/store/folioRestoration";
import {
  nearestVisibleTabId,
  nextQuireColor,
  normalizeQuires,
  type Quire,
  type QuireColor,
  type SavedQuireSnapshot,
} from "#/store/quires";

export type NavigationMode = "replace" | "new" | "smart";
export type TabType = "page" | "graph";
export interface OpenTabTarget {
  blockId?: string;
  heading?: string;
  /** `"new"` appends a tab regardless of the navigation mode. */
  mode?: "new";
}

type WorkspaceTransitionGuard = (proceed: () => void) => boolean;

let workspaceTransitionGuard: WorkspaceTransitionGuard | null = null;
let workspaceTransitionDepth = 0;

export function registerWorkspaceTransitionGuard(
  guard: WorkspaceTransitionGuard,
): () => void {
  workspaceTransitionGuard = guard;
  return () => {
    if (workspaceTransitionGuard === guard) workspaceTransitionGuard = null;
  };
}

export function runWorkspaceTransition(transition: () => void): boolean {
  if (workspaceTransitionDepth > 0) {
    transition();
    return true;
  }

  const proceed = () => {
    workspaceTransitionDepth += 1;
    try {
      transition();
    } finally {
      workspaceTransitionDepth -= 1;
    }
  };
  if (workspaceTransitionGuard?.(proceed)) return false;
  proceed();
  return true;
}

export interface OpenHistoryEntry {
  path: string;
  openedAt: number;
}

const OPEN_HISTORY_CAP = 32;

/** Prepend `path`, de-duplicate by path (newest wins), cap to 32 entries. */
export function pushOpenHistory(
  history: OpenHistoryEntry[],
  path: string,
  now: number,
): OpenHistoryEntry[] {
  const without = history.filter((e) => e.path !== path);
  return [{ path, openedAt: now }, ...without].slice(0, OPEN_HISTORY_CAP);
}

/** Persist migrations: v1→v2 adds openHistory, v2→v3 adds quires,
 * v3→v4 removes tab pins, v4→v5 persists page identity separately. */
export function migrateWorkspace(
  persisted: unknown,
  version: number,
): Partial<WorkspaceState> {
  let s = (persisted ?? {}) as Partial<WorkspaceState>;
  if (version < 2 || !Array.isArray(s.openHistory)) {
    s = { ...s, openHistory: [] };
  }
  if (version < 3 || typeof s.quires !== "object" || s.quires === null) {
    s = { ...s, quires: {} };
  }
  if (version < 4 && Array.isArray(s.tabs)) {
    s = {
      ...s,
      tabs: s.tabs.map((tab) => ({
        id: tab.id,
        pageId: tab.pageId,
        type: tab.type,
        path: tab.path,
        label: tab.label,
        lastActiveAt: tab.lastActiveAt,
        quireId: tab.quireId,
        focusBlockId: tab.focusBlockId,
        focusRequestId: tab.focusRequestId,
      })),
    };
  }
  // Invariant pass over rehydrated state (dangling quireIds, gaps in runs,
  // quires persisted by older/buggy builds).
  return { ...s, ...normalizeQuires(s.tabs ?? [], s.quires ?? {}) };
}

export interface TabDescriptor {
  id: string;
  type: TabType;
  /** Stable page identity from page metadata; distinct from the random tab ID. */
  pageId?: string;
  path?: string;
  label: string;
  /** Epoch ms of last activation — orders the RECENT accordion section. */
  lastActiveAt?: number;
  /** Membership in a quire (tab group). Members are kept contiguous. */
  quireId?: string;
  /** One-shot request to reveal a source block. Never persisted. */
  focusBlockId?: string;
  /** One-shot request to reveal a heading, using shared passage identity. */
  focusHeading?: string;
  /** Identity used to claim a focus request at most once. Never persisted. */
  focusRequestId?: string;
  /** Stable Folio mount key kept across an in-place draft promotion. Never persisted. */
  mountKey?: string;
}

export interface UpdateTabPathOptions {
  /** Keep the tab's Folio mounted across an in-place draft promotion. */
  preserveMount?: boolean;
}

export interface WorkspaceState {
  tabs: TabDescriptor[];
  activeTabId: string | null;
  navigationMode: NavigationMode;
  openHistory: OpenHistoryEntry[];
  quires: Record<string, Quire>;
}

type WorkspaceMode = "folio" | "constellation" | "launcher";

export const selectActiveTab = (s: WorkspaceState): TabDescriptor | undefined =>
  s.tabs.find((t) => t.id === s.activeTabId);

/** The workspace surface's display mode. Chrome (footer/nav) and content
 * (TabContent) must both read this so they cannot disagree. */
export const selectWorkspaceMode = (s: WorkspaceState): WorkspaceMode => {
  const active = selectActiveTab(s);
  if (active?.type === "graph") return "constellation";
  if (active?.type === "page" && active.path) return "folio";
  return "launcher";
};

/** A Folio destination shared by pointer drops and accessible move actions. */
export type TabMoveTarget =
  | { tabId: string; position: "before" | "after" }
  | { quireId: string }
  | { position: "end" };

interface WorkspaceActions {
  openTab: (
    type: TabType,
    path?: string,
    label?: string,
    target?: OpenTabTarget,
  ) => void;
  addTab: (tab: TabDescriptor) => void;
  closeTab: (tabId: string) => void;
  closeTabs: (tabIds: readonly string[]) => void;
  closeOtherTabs: (tabId: string) => void;
  closeAllTabs: () => void;
  closeArchivedPageTabs: (pageId: string, path: string) => void;
  activateTab: (tabId: string) => void;
  /** Apply a router-approved history destination without re-entering guards. */
  activateTabFromHistory: (tabId: string) => void;
  /** Drop focus without closing any tab — surfaces the empty-state launcher. */
  clearActiveTab: () => void;
  /** Clear all workspace and visit state when the workspace/vault is torn down. */
  clearWorkspace: () => void;
  clearTabFocus: (tabId: string) => void;
  takeTabFocus: (
    tabId: string,
    requestId: string,
  ) => Pick<OpenTabTarget, "blockId" | "heading"> | undefined;
  moveTab: (sourceTabId: string, target: TabMoveTarget) => void;
  updateTabLabel: (tabId: string, label: string) => void;
  setTabPageId: (tabId: string, pageId: string) => void;
  updateTabPath: (
    tabId: string,
    path: string,
    label?: string,
    options?: UpdateTabPathOptions,
  ) => void;
  setNavigationMode: (mode: NavigationMode) => void;
  createQuire: (tabIds: readonly string[], name: string) => void;
  addTabsToQuire: (tabIds: readonly string[], quireId: string) => void;
  removeTabFromQuire: (tabId: string) => void;
  renameQuire: (quireId: string, name: string) => void;
  recolorQuire: (quireId: string, color: QuireColor) => void;
  toggleQuireCollapse: (quireId: string) => void;
  closeQuireTabs: (quireId: string) => void;
  ungroupQuire: (quireId: string) => void;
  openSavedQuire: (snapshot: SavedQuireSnapshot) => void;
  linkSavedQuire: (quireId: string, savedId: string, revision: string) => void;
  unlinkSavedQuire: (savedId: string) => void;
}

function tabKey(type: TabType, path?: string): string {
  return type === "graph" ? "graph" : `page:${path}`;
}

function withoutTabFocus(tab: TabDescriptor): TabDescriptor {
  if (
    tab.focusBlockId === undefined &&
    tab.focusHeading === undefined &&
    tab.focusRequestId === undefined
  ) {
    return tab;
  }
  const {
    focusBlockId: _,
    focusHeading: __,
    focusRequestId: ___,
    ...rest
  } = tab;
  return rest;
}

function withoutTransientTabFields(tab: TabDescriptor): TabDescriptor {
  const withoutFocus = withoutTabFocus(tab);
  if (withoutFocus.mountKey === undefined) return withoutFocus;
  const { mountKey: _, ...rest } = withoutFocus;
  return rest;
}

function activatedTabState(
  state: WorkspaceState,
  tabId: string,
): Partial<WorkspaceState> {
  const tab = state.tabs.find((candidate) => candidate.id === tabId);
  const quire = tab?.quireId ? state.quires[tab.quireId] : undefined;
  return {
    activeTabId: tabId,
    tabs: state.tabs.map((candidate) =>
      candidate.id === tabId
        ? { ...candidate, lastActiveAt: Date.now() }
        : withoutTabFocus(candidate),
    ),
    quires: quire?.collapsed
      ? { ...state.quires, [quire.id]: { ...quire, collapsed: false } }
      : state.quires,
    openHistory:
      tab?.type === "page" && tab.path
        ? pushOpenHistory(state.openHistory, tab.path, Date.now())
        : state.openHistory,
  };
}

/** Re-establish quire invariants after a mutation; merge any extra changes. */
function normalized(
  tabs: TabDescriptor[],
  quires: Record<string, Quire>,
  extra: Partial<WorkspaceState> = {},
): Partial<WorkspaceState> {
  // extra first: normalizeQuires' tabs/quires always win, so callers cannot
  // accidentally override the invariant-enforced structure via `extra`.
  return { ...extra, ...normalizeQuires(tabs, quires) };
}

export const useWorkspaceStore = create<WorkspaceState & WorkspaceActions>()(
  persist(
    (set, get) => ({
      tabs: [],
      activeTabId: null,
      navigationMode: "smart",
      openHistory: [],
      quires: {},

      openTab(type, path, label, target) {
        const state = get();
        const key = tabKey(type, path);

        // Check for existing tab with same content
        const existing = state.tabs.find((t) => tabKey(t.type, t.path) === key);
        if (
          workspaceTransitionDepth === 0 &&
          existing?.id !== state.activeTabId
        ) {
          runWorkspaceTransition(() =>
            get().openTab(type, path, label, target),
          );
          return;
        }

        if (existing) {
          // Always focus existing tab regardless of mode; an explicit open of
          // a hidden tab auto-expands its quire (active is never hidden).
          const quire = existing.quireId
            ? state.quires[existing.quireId]
            : undefined;
          set({
            activeTabId: existing.id,
            tabs: state.tabs.map((t) =>
              t.id === existing.id
                ? {
                    ...t,
                    lastActiveAt: Date.now(),
                    focusBlockId:
                      existing.type === "page" ? target?.blockId : undefined,
                    focusHeading:
                      existing.type === "page" ? target?.heading : undefined,
                    focusRequestId:
                      existing.type === "page" &&
                      (target?.blockId || target?.heading)
                        ? crypto.randomUUID()
                        : undefined,
                  }
                : withoutTabFocus(t),
            ),
            quires: quire?.collapsed
              ? { ...state.quires, [quire.id]: { ...quire, collapsed: false } }
              : state.quires,
            openHistory:
              existing.type === "page" && existing.path
                ? pushOpenHistory(state.openHistory, existing.path, Date.now())
                : state.openHistory,
          });
          return;
        }

        const activeTab = selectActiveTab(state);
        // New page tabs inherit the active page tab's quire (self-assembling
        // research context); graph tabs never join quires. Only the append
        // branch uses this — replace mode keeps the slot's own quire. Never
        // inherit a collapsed quire: the new tab becomes active and must
        // stay visible.
        const inheritedQuire = activeTab?.quireId
          ? state.quires[activeTab.quireId]
          : undefined;
        const inheritedQuireId =
          type === "page" &&
          activeTab?.type === "page" &&
          !inheritedQuire?.collapsed
            ? activeTab.quireId
            : undefined;
        const newTab: TabDescriptor = {
          id: crypto.randomUUID(),
          type,
          path: type === "page" ? path : undefined,
          label: label ?? path ?? "Graph",
          lastActiveAt: Date.now(),
          focusBlockId: type === "page" ? target?.blockId : undefined,
          focusHeading: type === "page" ? target?.heading : undefined,
          focusRequestId:
            type === "page" && (target?.blockId || target?.heading)
              ? crypto.randomUUID()
              : undefined,
        };

        const nextHistory =
          type === "page" && path
            ? pushOpenHistory(state.openHistory, path, Date.now())
            : state.openHistory;

        if (
          state.navigationMode === "replace" &&
          state.activeTabId &&
          target?.mode !== "new"
        ) {
          if (
            activeTab &&
            (activeTab.type !== type || activeTab.path !== path)
          ) {
            clearFolioRestoration(activeTab.id);
            clearFolioHistoryForTab(activeTab.id);
          }
          // Replace the active tab's content; the slot keeps its quire.
          set(
            normalized(
              state.tabs.map((t) =>
                t.id === state.activeTabId
                  ? { ...newTab, id: t.id, quireId: t.quireId }
                  : withoutTabFocus(t),
              ),
              state.quires,
              { openHistory: nextHistory },
            ),
          );
        } else {
          // "new" or "smart" — append; normalize gathers it to its quire run.
          set(
            normalized(
              [
                ...state.tabs.map(withoutTabFocus),
                { ...newTab, quireId: inheritedQuireId },
              ],
              state.quires,
              { activeTabId: newTab.id, openHistory: nextHistory },
            ),
          );
        }
      },

      addTab(tab) {
        if (workspaceTransitionDepth === 0 && tab.id !== get().activeTabId) {
          runWorkspaceTransition(() => get().addTab(tab));
          return;
        }
        // Caller contract: do not pass a quireId belonging to a collapsed
        // quire — addTab activates the tab and would break the
        // active-tab-is-never-hidden invariant.
        set((state) =>
          normalized([...state.tabs.map(withoutTabFocus), tab], state.quires, {
            activeTabId: tab.id,
          }),
        );
      },

      closeTab(tabId) {
        get().closeTabs([tabId]);
      },

      closeTabs(tabIds) {
        const state = get();
        const selectedIds = new Set(tabIds);
        if (!state.tabs.some((tab) => selectedIds.has(tab.id))) return;
        if (
          workspaceTransitionDepth === 0 &&
          state.activeTabId !== null &&
          selectedIds.has(state.activeTabId)
        ) {
          runWorkspaceTransition(() => get().closeTabs([...selectedIds]));
          return;
        }

        const activeIndex = state.tabs.findIndex(
          (tab) => tab.id === state.activeTabId,
        );
        const nextTabs: TabDescriptor[] = [];
        let fallbackIndex = 0;
        for (const [index, tab] of state.tabs.entries()) {
          if (selectedIds.has(tab.id)) {
            clearFolioRestoration(tab.id);
            clearFolioHistoryForTab(tab.id);
          } else {
            nextTabs.push(tab);
            if (index < activeIndex) fallbackIndex += 1;
          }
        }
        const nextActive =
          state.activeTabId !== null && selectedIds.has(state.activeTabId)
            ? nearestVisibleTabId(nextTabs, state.quires, fallbackIndex)
            : state.activeTabId;

        set(
          normalized(nextTabs, state.quires, {
            activeTabId: nextActive,
          }),
        );
      },

      closeOtherTabs(tabId) {
        if (workspaceTransitionDepth === 0 && get().activeTabId !== tabId) {
          runWorkspaceTransition(() => get().closeOtherTabs(tabId));
          return;
        }
        for (const tab of get().tabs) {
          if (tab.id !== tabId) clearFolioHistoryForTab(tab.id);
        }
        set((state) =>
          normalized(
            state.tabs.filter((tab) => tab.id === tabId),
            state.quires,
            { activeTabId: tabId },
          ),
        );
      },

      closeAllTabs() {
        const state = get();
        if (state.tabs.length === 0) return;
        if (workspaceTransitionDepth === 0 && state.activeTabId !== null) {
          runWorkspaceTransition(() => get().closeAllTabs());
          return;
        }
        for (const tab of state.tabs) {
          clearFolioRestoration(tab.id);
          clearFolioHistoryForTab(tab.id);
        }
        set((s) => normalized([], s.quires, { activeTabId: null }));
      },

      closeArchivedPageTabs(pageId, path) {
        const state = get();
        const removedTabs = state.tabs.filter(
          (tab) =>
            tab.type === "page" && (tab.pageId === pageId || tab.path === path),
        );
        if (removedTabs.length === 0) return;

        const removedIds = new Set(removedTabs.map((tab) => tab.id));
        const removedPaths = new Set(
          removedTabs
            .map((tab) => tab.path)
            .filter((tabPath): tabPath is string => tabPath !== undefined),
        );
        removedPaths.add(path);
        for (const tab of removedTabs) {
          clearFolioRestoration(tab.id);
          clearFolioHistoryForTab(tab.id);
        }

        const firstRemovedIndex = state.tabs.findIndex((tab) =>
          removedIds.has(tab.id),
        );
        const nextTabs = state.tabs.filter((tab) => !removedIds.has(tab.id));
        const activeTabId =
          state.activeTabId && removedIds.has(state.activeTabId)
            ? nextTabs.length === 0
              ? null
              : nearestVisibleTabId(
                  nextTabs,
                  state.quires,
                  Math.min(firstRemovedIndex, nextTabs.length - 1),
                )
            : state.activeTabId;

        set(
          normalized(nextTabs, state.quires, {
            activeTabId,
            openHistory: state.openHistory.filter(
              (entry) => !removedPaths.has(entry.path),
            ),
          }),
        );
      },

      activateTab(tabId) {
        if (workspaceTransitionDepth === 0 && get().activeTabId !== tabId) {
          runWorkspaceTransition(() => get().activateTab(tabId));
          return;
        }
        set((state) => activatedTabState(state, tabId));
      },

      activateTabFromHistory(tabId) {
        set((state) => activatedTabState(state, tabId));
      },

      clearActiveTab() {
        if (workspaceTransitionDepth === 0 && get().activeTabId !== null) {
          runWorkspaceTransition(() => get().clearActiveTab());
          return;
        }
        set((state) => ({
          activeTabId: null,
          tabs: state.tabs.map(withoutTabFocus),
        }));
      },

      clearWorkspace() {
        clearFolioHistoryState();
        set({
          tabs: [],
          activeTabId: null,
          openHistory: [],
          quires: {},
        });
      },

      clearTabFocus(tabId) {
        set((state) => ({
          tabs: state.tabs.map((tab) =>
            tab.id === tabId ? withoutTabFocus(tab) : tab,
          ),
        }));
      },

      takeTabFocus(tabId, requestId) {
        const state = get();
        const tab = state.tabs.find((candidate) => candidate.id === tabId);
        if (
          tab?.focusRequestId !== requestId ||
          (tab.focusBlockId === undefined && tab.focusHeading === undefined)
        ) {
          return undefined;
        }
        set({
          tabs: state.tabs.map((candidate) =>
            candidate.id === tabId ? withoutTabFocus(candidate) : candidate,
          ),
        });
        return {
          ...(tab.focusBlockId ? { blockId: tab.focusBlockId } : {}),
          ...(tab.focusHeading ? { heading: tab.focusHeading } : {}),
        };
      },

      moveTab(sourceTabId, target) {
        set((state) => {
          const sourceIndex = state.tabs.findIndex(
            (tab) => tab.id === sourceTabId,
          );
          if (sourceIndex === -1) return state;

          const source = state.tabs[sourceIndex];
          const withoutSource = state.tabs.filter(
            (tab) => tab.id !== sourceTabId,
          );
          let targetQuireId: string | undefined;
          let insertAt: number;

          if ("tabId" in target) {
            if (target.tabId === sourceTabId) return state;
            const targetIndex = withoutSource.findIndex(
              (tab) => tab.id === target.tabId,
            );
            if (targetIndex === -1) return state;
            targetQuireId = withoutSource[targetIndex].quireId;
            insertAt = targetIndex + (target.position === "after" ? 1 : 0);
          } else if ("quireId" in target) {
            if (!state.quires[target.quireId]) return state;
            targetQuireId = target.quireId;
            const lastMemberIndex = withoutSource.reduce(
              (last, tab, index) =>
                tab.quireId === target.quireId ? index : last,
              -1,
            );
            insertAt =
              lastMemberIndex === -1
                ? Math.min(sourceIndex, withoutSource.length)
                : lastMemberIndex + 1;
          } else {
            targetQuireId = undefined;
            insertAt = withoutSource.length;
          }

          const moved =
            source.quireId === targetQuireId
              ? source
              : { ...source, quireId: targetQuireId };
          const tabs = [
            ...withoutSource.slice(0, insertAt),
            moved,
            ...withoutSource.slice(insertAt),
          ];
          const targetQuire = targetQuireId
            ? state.quires[targetQuireId]
            : undefined;
          const quires =
            sourceTabId === state.activeTabId && targetQuire?.collapsed
              ? {
                  ...state.quires,
                  [targetQuire.id]: { ...targetQuire, collapsed: false },
                }
              : state.quires;
          if (
            tabs.every((tab, index) => tab === state.tabs[index]) &&
            quires === state.quires
          ) {
            return state;
          }
          return normalized(tabs, quires);
        });
      },

      updateTabLabel(tabId, label) {
        set((state) => ({
          tabs: state.tabs.map((t) => (t.id === tabId ? { ...t, label } : t)),
        }));
      },

      setTabPageId(tabId, pageId) {
        set((state) => {
          const tab = state.tabs.find((candidate) => candidate.id === tabId);
          if (tab?.type !== "page" || tab.pageId === pageId) return state;
          return {
            tabs: state.tabs.map((candidate) =>
              candidate.id === tabId ? { ...candidate, pageId } : candidate,
            ),
          };
        });
      },

      updateTabPath(tabId, path, label, options) {
        const preserveMount = options?.preserveMount === true;
        const currentTab = get().tabs.find((tab) => tab.id === tabId);
        if (
          !preserveMount &&
          workspaceTransitionDepth === 0 &&
          currentTab?.id === get().activeTabId &&
          currentTab.path !== path
        ) {
          runWorkspaceTransition(() =>
            get().updateTabPath(tabId, path, label, options),
          );
          return;
        }
        if (currentTab && currentTab.path !== path) {
          clearFolioRestoration(tabId);
          clearFolioHistoryForTab(tabId);
        }
        set((state) => {
          const tab = state.tabs.find((t) => t.id === tabId);
          const oldPath = tab?.path;
          const nextHistory =
            tab?.type === "page" && oldPath && oldPath !== path
              ? pushOpenHistory(
                  state.openHistory.filter((e) => e.path !== oldPath),
                  path,
                  Date.now(),
                )
              : state.openHistory;
          return {
            tabs: state.tabs.map((t) => {
              if (t.id !== tabId) return t;
              const { mountKey: currentMountKey, ...rest } = t;
              const nextMountKey = preserveMount
                ? (currentMountKey ?? (oldPath !== path ? oldPath : undefined))
                : undefined;
              return {
                ...rest,
                path,
                ...(label !== undefined ? { label } : {}),
                ...(nextMountKey !== undefined
                  ? { mountKey: nextMountKey }
                  : {}),
              };
            }),
            openHistory: nextHistory,
          };
        });
      },

      setNavigationMode(mode) {
        set({ navigationMode: mode });
      },

      openSavedQuire(snapshot) {
        const members = snapshot.members.filter((member) => !member.missing);
        if (members.length === 0) return;
        if (workspaceTransitionDepth === 0) {
          runWorkspaceTransition(() => get().openSavedQuire(snapshot));
          return;
        }

        const state = get();
        const previous = Object.values(state.quires).find(
          (quire) => quire.savedId === snapshot.id,
        );
        const quire: Quire = {
          id: previous?.id ?? crypto.randomUUID(),
          name: snapshot.name,
          color: snapshot.color,
          collapsed: false,
          savedId: snapshot.id,
          savedRevision: snapshot.revision,
        };
        const byPageId = new Map<string, TabDescriptor>();
        const unidentifiedByPath = new Map<string, TabDescriptor>();
        for (const tab of state.tabs) {
          if (tab.type !== "page") continue;
          if (tab.pageId) byPageId.set(tab.pageId, tab);
          else if (tab.path) unidentifiedByPath.set(tab.path, tab);
        }
        const reusedIds = new Set<string>();
        const movedPaths = new Set<string>();
        const now = Date.now();
        const restored = members.map((member, index): TabDescriptor => {
          const existing =
            byPageId.get(member.page_id) ?? unidentifiedByPath.get(member.path);
          if (existing) {
            reusedIds.add(existing.id);
            if (existing.path && existing.path !== member.path) {
              movedPaths.add(existing.path);
              clearFolioRestoration(existing.id);
              clearFolioHistoryForTab(existing.id);
            }
          }
          return {
            ...(existing ? withoutTabFocus(existing) : {}),
            id: existing?.id ?? crypto.randomUUID(),
            type: "page",
            pageId: member.page_id,
            path: member.path,
            label: member.label,
            quireId: quire.id,
            lastActiveAt: index === 0 ? now : existing?.lastActiveAt,
          };
        });
        // Reopening replaces only group membership, never closes extra pages
        // browsed since saving. Shared tabs move here without losing their IDs.
        const remaining: TabDescriptor[] = [];
        let insertAt: number | undefined;
        for (const tab of state.tabs) {
          if (previous && tab.quireId === previous.id) {
            insertAt ??= remaining.length;
          }
          if (reusedIds.has(tab.id)) continue;
          const next = withoutTabFocus(tab);
          remaining.push(
            previous && next.quireId === previous.id
              ? { ...next, quireId: undefined }
              : next,
          );
        }
        remaining.splice(insertAt ?? remaining.length, 0, ...restored);
        set(
          normalized(
            remaining,
            { ...state.quires, [quire.id]: quire },
            {
              activeTabId: restored[0].id,
              openHistory: pushOpenHistory(
                state.openHistory.filter(
                  (entry) => !movedPaths.has(entry.path),
                ),
                restored[0].path ?? members[0].path,
                now,
              ),
            },
          ),
        );
      },

      linkSavedQuire(quireId, savedId, revision) {
        set((state) => {
          const quire = state.quires[quireId];
          if (!quire) return state;
          return {
            quires: {
              ...state.quires,
              [quireId]: { ...quire, savedId, savedRevision: revision },
            },
          };
        });
      },

      unlinkSavedQuire(savedId) {
        set((state) => ({
          quires: Object.fromEntries(
            Object.entries(state.quires).map(([id, quire]) => {
              if (quire.savedId !== savedId) return [id, quire];
              const { savedId: _, savedRevision: __, ...local } = quire;
              return [id, local];
            }),
          ),
        }));
      },

      createQuire(tabIds, name) {
        const selectedIds = new Set(tabIds);
        set((state) => {
          if (
            !state.tabs.some(
              (tab) => tab.type === "page" && selectedIds.has(tab.id),
            )
          ) {
            return state;
          }
          const quire: Quire = {
            id: crypto.randomUUID(),
            name: name.trim() || "QUIRE",
            color: nextQuireColor(state.quires),
            collapsed: false,
          };
          return normalized(
            state.tabs.map((tab) =>
              tab.type === "page" && selectedIds.has(tab.id)
                ? { ...tab, quireId: quire.id }
                : tab,
            ),
            { ...state.quires, [quire.id]: quire },
          );
        });
      },

      addTabsToQuire(tabIds, quireId) {
        const selectedIds = new Set(tabIds);
        set((state) => {
          const quire = state.quires[quireId];
          if (!quire) return state;
          const incoming = state.tabs.filter(
            (tab) =>
              tab.type === "page" &&
              selectedIds.has(tab.id) &&
              tab.quireId !== quireId,
          );
          if (incoming.length === 0) return state;
          // Existing members keep their order; newcomers follow in workspace
          // order, regardless of checkbox selection order.
          const incomingIds = new Set(incoming.map((tab) => tab.id));
          const remaining = state.tabs.filter(
            (tab) => !incomingIds.has(tab.id),
          );
          const lastMemberIdx = remaining.reduce(
            (acc, tab, index) => (tab.quireId === quireId ? index : acc),
            -1,
          );
          const insertAt =
            lastMemberIdx === -1 ? remaining.length : lastMemberIdx + 1;
          const reordered = [
            ...remaining.slice(0, insertAt),
            ...incoming.map((tab) => ({ ...tab, quireId })),
            ...remaining.slice(insertAt),
          ];
          const expand =
            quire.collapsed &&
            state.activeTabId !== null &&
            incomingIds.has(state.activeTabId);
          return normalized(
            reordered,
            expand
              ? { ...state.quires, [quireId]: { ...quire, collapsed: false } }
              : state.quires,
          );
        });
      },

      removeTabFromQuire(tabId) {
        set((state) =>
          normalized(
            state.tabs.map((t) =>
              t.id === tabId ? { ...t, quireId: undefined } : t,
            ),
            state.quires,
          ),
        );
      },

      renameQuire(quireId, name) {
        set((state) => {
          const quire = state.quires[quireId];
          if (!quire) return state;
          return {
            quires: {
              ...state.quires,
              [quireId]: { ...quire, name: name.trim() || quire.name },
            },
          };
        });
      },

      recolorQuire(quireId, color) {
        set((state) => {
          const quire = state.quires[quireId];
          if (!quire) return state;
          return {
            quires: { ...state.quires, [quireId]: { ...quire, color } },
          };
        });
      },

      toggleQuireCollapse(quireId) {
        const current = get();
        const active = selectActiveTab(current);
        if (
          workspaceTransitionDepth === 0 &&
          current.quires[quireId]?.collapsed === false &&
          active?.quireId === quireId
        ) {
          runWorkspaceTransition(() => get().toggleQuireCollapse(quireId));
          return;
        }
        set((state) => {
          const quire = state.quires[quireId];
          if (!quire) return state;
          const quires = {
            ...state.quires,
            [quireId]: { ...quire, collapsed: !quire.collapsed },
          };
          let activeTabId = state.activeTabId;
          if (!quire.collapsed) {
            // Collapsing: if the active tab just went hidden, re-home activation.
            const active = selectActiveTab(state);
            if (active?.quireId === quireId) {
              const idx = state.tabs.findIndex((t) => t.id === active.id);
              activeTabId = nearestVisibleTabId(state.tabs, quires, idx);
            }
          }
          return { quires, activeTabId };
        });
      },

      closeQuireTabs(quireId) {
        const current = get();
        const active = selectActiveTab(current);
        if (workspaceTransitionDepth === 0 && active?.quireId === quireId) {
          runWorkspaceTransition(() => get().closeQuireTabs(quireId));
          return;
        }
        for (const tab of current.tabs) {
          if (tab.quireId !== quireId) continue;
          clearFolioRestoration(tab.id);
          clearFolioHistoryForTab(tab.id);
        }
        set((state) => {
          const firstIdx = state.tabs.findIndex(
            (tab) => tab.quireId === quireId,
          );
          const nextTabs = state.tabs.filter((tab) => tab.quireId !== quireId);
          let activeTabId = state.activeTabId;
          if (activeTabId && !nextTabs.some((tab) => tab.id === activeTabId)) {
            const at = Math.min(
              Math.max(firstIdx, 0),
              Math.max(nextTabs.length - 1, 0),
            );
            activeTabId = nearestVisibleTabId(nextTabs, state.quires, at);
          }
          return normalized(nextTabs, state.quires, { activeTabId });
        });
      },

      ungroupQuire(quireId) {
        set((state) => {
          const { [quireId]: _, ...rest } = state.quires;
          return normalized(
            state.tabs.map((t) =>
              t.quireId === quireId ? { ...t, quireId: undefined } : t,
            ),
            rest,
          );
        });
      },
    }),
    {
      name: "clepsydra.workspace",
      version: 5,
      migrate: (persisted, version): Partial<WorkspaceState> =>
        migrateWorkspace(persisted, version),
      partialize: (state) => ({
        ...state,
        tabs: state.tabs.map(withoutTransientTabFields),
      }),
    },
  ),
);
