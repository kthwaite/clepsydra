import { type RefObject, useEffect } from "react";
import { Editor, Element as SlateElement, Transforms } from "slate";
import { ReactEditor } from "slate-react";
import { toast } from "sonner";
import { useAiJournalToday } from "#/api/aiJournal";
import { useJournalToday } from "#/api/journal";
import type { CustomEditor } from "#/editor/types";
import type { PageEditorState } from "#/editor/usePageEditor";
import { todayAiJournalPath, todayJournalPath } from "#/lib/journal";
import { findPreviewPassage } from "#/lib/previewPassage";
import { useWorkspaceStore } from "#/store/workspace";

/** The real page behind a today's-journal draft path. */
export type TodayJournalTarget = {
  path: string;
  meta: { title?: string | null };
};

/** Resolves a today's-journal (or AI journal) draft path to its real page.
 *  `pending` holds the Folio body until the tab is repointed there. */
export function useTodayJournal(path: string): {
  pending: boolean;
  target: TodayJournalTarget | null | undefined;
} {
  const isTodayDraftPath = path === todayJournalPath();
  const { data: journalToday, isLoading: isJournalTodayLoading } =
    useJournalToday(isTodayDraftPath);
  const isTodayAiDraftPath = path === todayAiJournalPath();
  const { data: aiJournalToday, isLoading: isAiJournalTodayLoading } =
    useAiJournalToday(isTodayAiDraftPath);
  return {
    pending: Boolean(
      (isTodayDraftPath &&
        (isJournalTodayLoading ||
          (journalToday && journalToday.path !== path))) ||
        (isTodayAiDraftPath &&
          (isAiJournalTodayLoading ||
            (aiJournalToday && aiJournalToday.path !== path))),
    ),
    target: isTodayDraftPath
      ? journalToday
      : isTodayAiDraftPath
        ? aiJournalToday
        : undefined,
  };
}

/** True while a live today's-journal draft owns local edits or an active
 *  create-on-first-write promotion and must not be replaced by the stale-draft
 *  redirect surface. */
export function shouldHoldTodayJournalRedirect(
  editor: Partial<
    Pick<PageEditorState, "saveStatus" | "ensuredPath" | "promotedPath">
  >,
): boolean {
  return (
    editor.saveStatus === "unsaved" ||
    editor.saveStatus === "saving" ||
    Boolean(editor.ensuredPath) ||
    Boolean(editor.promotedPath)
  );
}

type FolioTabOptions = {
  tabId: string;
  path: string;
  editor: Pick<
    PageEditorState,
    "pageId" | "title" | "isLoading" | "isEditorSynchronized"
  > &
    Partial<
      Pick<PageEditorState, "saveStatus" | "ensuredPath" | "promotedPath">
    >;
  todayJournal: TodayJournalTarget | null | undefined;
  /** The body is a read-only conversation, so a focus request lands on the
   *  block's element instead of the Slate caret. */
  conversationReadOnly: boolean;
  bodyRef: RefObject<HTMLDivElement | null>;
  folioEditorRef: RefObject<CustomEditor | null>;
};

/** Keeps the workspace tab hosting a Folio in step with its page. */
export function useFolioTab({
  tabId,
  path,
  editor,
  todayJournal,
  conversationReadOnly,
  bodyRef,
  folioEditorRef,
}: FolioTabOptions) {
  const updateTabLabel = useWorkspaceStore((s) => s.updateTabLabel);
  const updateTabPath = useWorkspaceStore((s) => s.updateTabPath);
  const setTabPageId = useWorkspaceStore((state) => state.setTabPageId);
  const closeTab = useWorkspaceStore((s) => s.closeTab);
  const tabQuire = useWorkspaceStore((s) => {
    const quireId = s.tabs.find((tab) => tab.id === tabId)?.quireId;
    return quireId ? s.quires[quireId] : undefined;
  });
  const focusRequestId = useWorkspaceStore(
    (state) => state.tabs.find((tab) => tab.id === tabId)?.focusRequestId,
  );
  const takeTabFocus = useWorkspaceStore((state) => state.takeTabFocus);
  const isActiveTab = useWorkspaceStore((s) => s.activeTabId === tabId);

  useEffect(() => {
    if (editor.pageId) setTabPageId(tabId, editor.pageId);
  }, [editor.pageId, setTabPageId, tabId]);

  const promotedPath = editor.promotedPath ?? null;
  const holdTodayRedirect = shouldHoldTodayJournalRedirect(editor);

  useEffect(() => {
    if (promotedPath && promotedPath !== path) {
      updateTabPath(tabId, promotedPath, editor.title || undefined, {
        preserveMount: true,
      });
      return;
    }
    if (
      !holdTodayRedirect &&
      todayJournal?.path &&
      todayJournal.path !== path
    ) {
      updateTabPath(
        tabId,
        todayJournal.path,
        todayJournal.meta.title ?? undefined,
      );
    }
  }, [
    editor.title,
    holdTodayRedirect,
    path,
    promotedPath,
    tabId,
    todayJournal,
    updateTabPath,
  ]);

  useEffect(() => {
    if (editor.title) updateTabLabel(tabId, editor.title);
  }, [tabId, editor.title, updateTabLabel]);

  useEffect(() => {
    if (!focusRequestId || editor.isLoading || !editor.isEditorSynchronized) {
      return;
    }
    const passage = takeTabFocus(tabId, focusRequestId);
    if (!passage || !bodyRef.current) return;

    const target = findPreviewPassage(bodyRef.current, passage);
    if (!target) {
      toast.error(
        passage.heading
          ? `Heading “${passage.heading}” not found on this page`
          : "Referenced block not found on this page",
      );
      return;
    }

    target.scrollIntoView({ block: "center", inline: "nearest" });
    if (
      !conversationReadOnly &&
      folioEditorRef.current &&
      (!passage.heading ||
        ReactEditor.hasDOMNode(folioEditorRef.current, target))
    ) {
      const editorInstance = folioEditorRef.current;
      const entry = passage.blockId
        ? Editor.nodes(editorInstance, {
            at: [],
            match: (node) =>
              SlateElement.isElement(node) &&
              node.type !== "block-ref" &&
              "blockId" in node &&
              node.blockId === passage.blockId,
          }).next().value
        : (() => {
            const node = ReactEditor.toSlateNode(editorInstance, target);
            return [node, ReactEditor.findPath(editorInstance, node)] as const;
          })();
      if (entry) {
        Transforms.select(
          editorInstance,
          Editor.start(editorInstance, entry[1]),
        );
        ReactEditor.focus(editorInstance);
      }
      return;
    }

    const hadTabIndex = target.hasAttribute("tabindex");
    if (!hadTabIndex) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    if (!hadTabIndex) target.removeAttribute("tabindex");
  }, [
    bodyRef,
    conversationReadOnly,
    editor.isLoading,
    editor.isEditorSynchronized,
    focusRequestId,
    folioEditorRef,
    tabId,
    takeTabFocus,
  ]);

  // Assigning a kind/project writes frontmatter AND moves the file, so the
  // page path changes. Repoint the open tab to the new path; because FOLIO is
  // keyed on the tab path (TabContent), this remounts the editor at the new
  // location — the entire follow mechanism.
  const followMove = (data: { id?: string; path?: string }) => {
    const tab = useWorkspaceStore
      .getState()
      .tabs.find((tab) => tab.id === tabId);
    if (tab?.type !== "page" || (data.id && tab.pageId !== data.id))
      return;
    if (data.path && data.path !== tab.path) updateTabPath(tabId, data.path);
  };

  return { tabQuire, isActiveTab, updateTabPath, closeTab, followMove };
}
