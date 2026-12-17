import type { useNavigate } from "@tanstack/react-router";
import type { FeatureFlags, FeatureName } from "#/api/features";
import type { CodexView } from "#/components/codex/useCodexView";
import { DEFAULT_DOC_SLUG } from "#/docs/constants";
import type {
  ActivateTabWithFolioHistory,
  LeaveFolioWorkspace,
} from "#/hooks/useFolioHistoryNavigation";
import type { ShortcutId } from "#/lib/shortcuts";
import {
  type OpenTabTarget,
  type TabType,
  useWorkspaceStore,
} from "#/store/workspace";

export interface ViewNavDeps {
  navigate: ReturnType<typeof useNavigate>;
  /** useOpenTab's opener: opens the tab, stamps folioOriginTabId, and
   * navigates to /workspace inside a workspace transition. */
  openTab: (
    type: TabType,
    path?: string,
    label?: string,
    target?: OpenTabTarget,
  ) => void;
  activateTab: ActivateTabWithFolioHistory;
  leaveWorkspace: LeaveFolioWorkspace;
}

export type ContentsGroup =
  | "Write"
  | "Organise"
  | "Gather"
  | "Maintain"
  | "Reference";

export const CONTENTS_GROUPS: readonly ContentsGroup[] = [
  "Write",
  "Organise",
  "Gather",
  "Maintain",
  "Reference",
];

interface ViewDescriptor {
  /** Header/Contents text and screen name. */
  label: string;
  /** Contents sheet group; null = not listed (home, transient states). */
  group: ContentsGroup | null;
  /** One line under the name in Contents. */
  description: string;
  /** Registered shortcut shown as a hint in Contents. */
  shortcut: ShortcutId | null;
  showsSheaf: boolean;
  feature: FeatureName | null;
  /** Route owns the entire content window; suppress both responsive shells. */
  fullPage?: boolean;
  /** Which rail/mobile entry highlights while this view is current; null =
   * no highlight (repairs, conflicts). */
  navRoot: CodexView | null;
  /** Mobile bottom-bar label, for views in MOBILE_BAR. */
  mobile: { label: string } | null;
  /** Navigate to this view; null for states that are not direct targets. */
  go: ((deps: ViewNavDeps) => void) | null;
}

export const VIEW_REGISTRY: Record<CodexView, ViewDescriptor> = {
  atrium: {
    label: "Atrium",
    group: null,
    description: "Today at a glance.",
    shortcut: "nav.atrium",
    showsSheaf: false,
    feature: null,
    navRoot: "atrium",
    mobile: { label: "Today" },
    go: ({ navigate }) => void navigate({ to: "/" }),
  },
  folio: {
    label: "Folio",
    group: "Write",
    description: "Pages, notes and journals, open as tabs.",
    shortcut: null,
    showsSheaf: true,
    feature: null,
    navRoot: "folio",
    mobile: { label: "Folio" },
    go: ({ activateTab, leaveWorkspace, navigate }) => {
      const store = useWorkspaceStore.getState();
      let page = store.tabs.find(
        (tab) => tab.id === store.activeTabId && tab.type === "page",
      );
      if (!page) {
        // Graph activation replaces activeTabId, but page recency is persisted.
        for (const tab of store.tabs) {
          if (
            tab.type === "page" &&
            (!page || (tab.lastActiveAt ?? 0) > (page.lastActiveAt ?? 0))
          ) {
            page = tab;
          }
        }
      }
      if (page) {
        activateTab(page.id);
        return;
      }
      leaveWorkspace(() => {
        store.clearActiveTab();
        void navigate({ to: "/workspace" });
      });
    },
  },
  launcher: {
    label: "Launcher",
    group: null,
    description: "Open a page to start.",
    shortcut: null,
    showsSheaf: true,
    feature: null,
    navRoot: "folio",
    mobile: null,
    go: null,
  },
  constellation: {
    label: "Constellation",
    group: "Organise",
    description: "The link graph.",
    shortcut: "nav.constellation",
    showsSheaf: false,
    feature: null,
    navRoot: "constellation",
    mobile: null,
    go: ({ openTab }) => openTab("graph"),
  },
  gazetteer: {
    label: "Gazetteer",
    group: "Organise",
    description: "Every page, filtered and sorted.",
    shortcut: "nav.gazetteer",
    showsSheaf: true,
    feature: null,
    navRoot: "gazetteer",
    mobile: null,
    go: ({ navigate }) => void navigate({ to: "/gazetteer" }),
  },
  calendar: {
    label: "Calendar",
    group: "Organise",
    description: "Pages by the day they were made.",
    shortcut: null,
    showsSheaf: false,
    feature: null,
    navRoot: "calendar",
    mobile: null,
    go: ({ navigate }) => void navigate({ to: "/calendar" }),
  },
  stats: {
    label: "Stats",
    group: "Maintain",
    description: "Activity over time.",
    shortcut: null,
    showsSheaf: false,
    feature: null,
    navRoot: "stats",
    mobile: null,
    go: ({ navigate }) => void navigate({ to: "/stats" }),
  },
  tasking: {
    label: "Tasking",
    group: "Organise",
    description: "Board, backlog, cycles and timeline.",
    shortcut: "nav.tasking",
    showsSheaf: false,
    feature: null,
    navRoot: "tasking",
    mobile: { label: "Tasks" },
    go: ({ navigate }) => void navigate({ to: "/tasking" }),
  },
  academic: {
    label: "Academic",
    group: "Gather",
    description: "DOI, ISBN and Zotero imports.",
    shortcut: null,
    showsSheaf: false,
    feature: "academic",
    navRoot: "academic",
    mobile: null,
    go: ({ navigate }) => void navigate({ to: "/academic" }),
  },
  bases: {
    label: "Bases",
    group: "Organise",
    description: "Saved queries as tables and boards.",
    shortcut: null,
    showsSheaf: false,
    feature: null,
    navRoot: "bases",
    mobile: null,
    go: ({ navigate }) => void navigate({ to: "/bases" }),
  },
  feeds: {
    label: "Feeds",
    group: "Gather",
    description: "Browse sources and saved posts.",
    shortcut: null,
    showsSheaf: false,
    feature: "feeds",
    navRoot: "feeds",
    mobile: null,
    go: ({ navigate }) => void navigate({ to: "/feeds" }),
  },
  docs: {
    label: "Docs",
    group: "Reference",
    description: "How Clepsydra works.",
    shortcut: null,
    showsSheaf: false,
    feature: null,
    navRoot: "docs",
    mobile: null,
    go: ({ navigate }) =>
      void navigate({ to: "/docs/$slug", params: { slug: DEFAULT_DOC_SLUG } }),
  },
  archive: {
    label: "Archive",
    group: null,
    description: "Web pages captured whole.",
    shortcut: null,
    showsSheaf: false,
    feature: null,
    fullPage: true,
    navRoot: null,
    mobile: null,
    go: null,
  },
  rubbish: {
    label: "Rubbish",
    group: "Maintain",
    description: "Binned pages, restorable.",
    shortcut: null,
    showsSheaf: false,
    feature: null,
    navRoot: "rubbish",
    mobile: null,
    go: ({ navigate }) => void navigate({ to: "/rubbish" }),
  },
  repairs: {
    label: "Repairs",
    group: "Maintain",
    description: "Broken links, labels and codes.",
    shortcut: null,
    showsSheaf: false,
    feature: null,
    navRoot: null,
    mobile: null,
    go: ({ navigate }) => void navigate({ to: "/repairs" }),
  },
  agenda: {
    label: "Agenda",
    group: "Write",
    description: "Every open todo, across every page.",
    shortcut: null,
    showsSheaf: false,
    feature: null,
    navRoot: "agenda",
    mobile: { label: "Agenda" },
    go: ({ navigate }) => void navigate({ to: "/agenda" }),
  },
  conflicts: {
    label: "Conflicts",
    group: "Maintain",
    description: "Sync copies waiting to be resolved.",
    shortcut: null,
    showsSheaf: false,
    feature: null,
    navRoot: null,
    mobile: null,
    go: ({ navigate }) => void navigate({ to: "/conflicts" }),
  },
};

/** Header nav: the core three. Everything else lives in Contents. */
export const CORE_NAV: readonly CodexView[] = ["folio", "tasking", "gazetteer"];

export function isCoreView(view: CodexView): boolean {
  const root = VIEW_REGISTRY[view].navRoot;
  return root !== null && CORE_NAV.includes(root);
}

export function contentsGroups(
  features: FeatureFlags,
): Array<{ group: ContentsGroup; views: CodexView[] }> {
  const views = enabledNavItems(
    (Object.keys(VIEW_REGISTRY) as CodexView[]).filter(
      (v) => VIEW_REGISTRY[v].group !== null && VIEW_REGISTRY[v].go !== null,
    ),
    features,
  );
  return CONTENTS_GROUPS.map((group) => ({
    group,
    views: views.filter((v) => VIEW_REGISTRY[v].group === group),
  })).filter((g) => g.views.length > 0);
}

/** Mobile bottom bar (spec §9 Q3): four screens plus the Search slot. */
export type MobileSlot = CodexView | "search";
export const MOBILE_BAR: readonly MobileSlot[] = [
  "atrium",
  "agenda",
  "tasking",
  "search",
  "folio",
];

/** Screens reached from mobile Search's "Go to" chips. */
export const MOBILE_GO_TO: readonly CodexView[] = [
  "gazetteer",
  "bases",
  "feeds",
  "academic",
  "constellation",
  "rubbish",
];

export function enabledNavItems(
  items: readonly CodexView[],
  features: FeatureFlags,
): CodexView[] {
  return items.filter((view) => {
    const feature = VIEW_REGISTRY[view].feature;
    return feature === null || features[feature];
  });
}

export function goToView(view: CodexView, deps: ViewNavDeps): void {
  const go = VIEW_REGISTRY[view].go;
  if (!go) return;
  if (view === "folio" || view === "constellation") {
    go(deps);
    return;
  }
  deps.leaveWorkspace(() => go(deps));
}
