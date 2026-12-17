import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  PanelRightOpen,
  Pencil,
} from "lucide-react";
import {
  type CSSProperties,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type Descendant, Element as SlateElement } from "slate";
import type { AttachmentInfo } from "#/api/attachments";
import {
  useBacklinks,
  useOutlinks,
  useSimilar,
  useTagSuggestions,
  useUnlinkedMentions,
} from "#/api/index";
import { useJournalEditorOptions } from "#/api/journal";
import { type ArchivedPage, useAssignPage } from "#/api/pages";
import { ensureProject } from "#/api/projects";
import type { PageMeta } from "#/api/types";
import {
  PageAttachmentGallery,
  PageAttachmentSection,
} from "#/components/attachments/PageAttachmentGallery";
import { useAttachmentDropUpload } from "#/components/attachments/useAttachmentDropUpload";
import { FolioCalendarSection } from "#/components/calendar/FolioCalendarSection";
import { AiConversationControls } from "#/components/codex/AiConversationControls";
import { CLink } from "#/components/codex/CLink";
import {
  FolioError,
  resetErroredQueries,
  toError,
} from "#/components/codex/FolioError";
import { FolioNotFound } from "#/components/codex/FolioNotFound";
import { FolioProperties } from "#/components/codex/FolioProperties";
import {
  countWordsFromSlate,
  shortFolio,
  visibleFolioOutlinks,
} from "#/components/codex/folio-utils";
import { resolveFolioSurface } from "#/components/codex/folioSurface";
import { buildToc } from "#/components/codex/folioToc";
import {
  highlightMatch,
  plainWikiText,
} from "#/components/codex/highlightMatch";
import { KindSelect } from "#/components/codex/KindSelect";
import { LockedFolio } from "#/components/codex/LockedFolio";
import { MeetingHistory } from "#/components/codex/MeetingHistory";
import { MobileFolioLayout } from "#/components/codex/MobileFolioLayout";
import { ProjectCombo } from "#/components/codex/ProjectCombo";
import { ProjectOverviewLink } from "#/components/codex/ProjectOverviewLink";
import { RawMarkdownEditor } from "#/components/codex/RawMarkdownEditor";
import { ReadingColumnResizer } from "#/components/codex/ReadingColumnResizer";
import { useSetReadingProgress } from "#/components/codex/ReadingProgressContext";
import { RecipeFolioBody } from "#/components/codex/recipe/RecipeFolioBody";
import { useCollapsibleRail } from "#/components/codex/useCollapsibleRail";
import { useEmbedTocExpander } from "#/components/codex/useEmbedTocExpander";
import { useFolioMode } from "#/components/codex/useFolioMode";
import { useFolioRestoration } from "#/components/codex/useFolioRestoration";
import {
  shouldHoldTodayJournalRedirect,
  useFolioTab,
  useTodayJournal,
} from "#/components/codex/useFolioTab";
import {
  RawMarkdownNavigationGuard,
  useRawMarkdownSession,
} from "#/components/codex/useRawMarkdownSession";
import { useReadingColumn } from "#/components/codex/useReadingColumn";
import { useScrollSpy } from "#/components/codex/useScrollSpy";
import { OfflineUnavailable } from "#/components/OfflineUnavailable";
import { Button } from "#/components/ui/button";
import { TagInput } from "#/components/ui/tag-input";
import { useOptionalEncryptionActions } from "#/crypto/EncryptionProvider";
import { BaseRenderingProvider } from "#/editor/baseRendering";
import { FolioToolbarHost } from "#/editor/CompactToolbar";
import { diagnoseConversationMarkdown } from "#/editor/conversation/marker";
import { ConversationPresentationProvider } from "#/editor/conversation/presentation";
import { insertConversationTurn } from "#/editor/conversation/transforms";
import { slateToMarkdown } from "#/editor/convert";
import { PageEditorHeader, RawMarkdownButton } from "#/editor/PageEditorHeader";
import { SaveIndicator } from "#/editor/SaveIndicator";
import { SlateEditor, type SlateEditorProps } from "#/editor/SlateEditor";
import type { CustomEditor } from "#/editor/types";
import { usePageEditor } from "#/editor/usePageEditor";
import { WikilinkResolutionProvider } from "#/editor/wikilinkResolution";
import { useDebounce } from "#/hooks/useDebounce";
import {
  replaceFolioHistoryAfterArchive,
  useLeaveFolioWorkspace,
} from "#/hooks/useFolioHistoryNavigation";
import { useMobileLayout } from "#/hooks/useMobileLayout";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { aiJournalDateFromPath, journalDateFromPath } from "#/lib/journal";
import { kindDisplayLabel, resolveKind } from "#/lib/kind";
import { presentationFor } from "#/lib/kindPresentation";
import { formatChord, matchesChord, SHORTCUTS } from "#/lib/shortcuts";
import { formatAbsoluteDate, formatRelativeTime } from "#/lib/time";
import { useProjects } from "#/lib/useProjects";
import { isOfflineUncached } from "#/offline/swPolicy";
import {
  parseRecipeMarkdown,
  serializeRecipeMarkdown,
} from "#/recipe/recipeCodec";
import { useFolioDock } from "#/store/folioDock";
import {
  FOLIO_LEFT_RAIL,
  FOLIO_RIGHT_RAIL,
  useFolioRails,
} from "#/store/folioRails";
import { useFooterContext } from "#/store/footerContext";
import { quireColorVar } from "#/store/quires";
import { runWorkspaceTransition, useWorkspaceStore } from "#/store/workspace";
import { FolioInspector } from "./FolioInspector";
import { PageRail } from "./PageRail";
import { Sheaf } from "./Sheaf";
import "./folio.css";

type FolioProps = {
  tabId: string;
  path: string;
};

const EMPTY_EDITOR_VALUE: [] = [];

function containsBlockId(nodes: Descendant[]): boolean {
  return nodes.some(
    (node) =>
      SlateElement.isElement(node) &&
      (("blockId" in node && typeof node.blockId === "string") ||
        containsBlockId(node.children)),
  );
}

const NoteProtectionDialog = lazy(() =>
  import("#/components/codex/NoteProtectionDialog").then((module) => ({
    default: module.NoteProtectionDialog,
  })),
);

const AttachmentManager = lazy(() =>
  import("#/components/attachments/AttachmentManager").then((module) => ({
    default: module.AttachmentManager,
  })),
);

const PageActionsMenu = lazy(() =>
  import("#/components/page-tree/PageActionsMenu").then((module) => ({
    default: module.PageActionsMenu,
  })),
);

const FolderActionsMenu = lazy(() =>
  import("#/components/page-tree/FolderActionsMenu").then((module) => ({
    default: module.FolderActionsMenu,
  })),
);

export function Folio({ tabId, path }: FolioProps) {
  const mobile = useMobileLayout();
  const navigate = useNavigate();
  const router = useRouter();
  const routerHistory = router?.history;
  const leaveFolioWorkspace = useLeaveFolioWorkspace();
  const todayJournal = useTodayJournal(path);
  const editor = usePageEditor(path, useJournalEditorOptions(path));
  const { data: backlinks } = useBacklinks(path);
  const { data: unlinkedMentions } = useUnlinkedMentions(path);
  const { data: outlinks } = useOutlinks(path);
  const visibleOutlinks = useMemo(
    () => visibleFolioOutlinks(outlinks),
    [outlinks],
  );
  const { data: similar } = useSimilar(path);
  const [tagSuggestionQuery, setTagSuggestionQuery] = useState("");
  const debouncedTagSuggestionQuery = useDebounce(tagSuggestionQuery, 200);
  const tagSuggestionEnabled = debouncedTagSuggestionQuery.length > 0;
  const tagSuggestionRequest = useTagSuggestions(
    debouncedTagSuggestionQuery,
    12,
    tagSuggestionEnabled,
  );
  const tagSuggestionsCurrent =
    tagSuggestionQuery === debouncedTagSuggestionQuery;
  const tagSuggestions = useMemo(
    () =>
      tagSuggestionsCurrent
        ? (tagSuggestionRequest.data ?? []).map(({ tag }) => tag)
        : [],
    [tagSuggestionRequest.data, tagSuggestionsCurrent],
  );
  const tagSuggestionsLoading =
    tagSuggestionQuery.length > 0 &&
    (!tagSuggestionsCurrent ||
      tagSuggestionRequest.isLoading ||
      tagSuggestionRequest.isFetching);
  const tagSuggestionsError =
    tagSuggestionsCurrent &&
    !tagSuggestionRequest.isFetching &&
    tagSuggestionRequest.error
      ? new Error(tagSuggestionRequest.error.error)
      : null;
  const closeArchivedPageTabs = useWorkspaceStore(
    (state) => state.closeArchivedPageTabs,
  );
  const handleArchived = useCallback(
    (archived: ArchivedPage) => {
      closeArchivedPageTabs(archived.page_id, archived.original_path);
      if (routerHistory) replaceFolioHistoryAfterArchive(routerHistory);
      if (mobile) void navigate({ to: "/" });
    },
    [closeArchivedPageTabs, mobile, navigate, routerHistory],
  );
  const onMobileBack = () => {
    if (!router.history.canGoBack()) {
      leaveFolioWorkspace(() => {
        void navigate({ to: "/" });
      });
      return;
    }

    router.history.back();
  };

  const assign = useAssignPage();
  const projects = useProjects();
  const setProgress = useSetReadingProgress();
  const encryptionActions = useOptionalEncryptionActions();
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const pendingProgressFrame = useRef<number | null>(null);
  const latestProgress = useRef(0);
  const [protectionDialog, setProtectionDialog] = useState<
    "protect" | "unprotect" | null
  >(null);
  const [attachmentsOpen, setAttachmentsOpen] = useState(false);
  const [organizationOpen, setOrganizationOpen] = useState(false);
  const folioEditorRef = useRef<CustomEditor | null>(null);
  const [, refreshAttachmentDocument] = useState(0);
  const {
    conversationMode,
    setConversationMode,
    recipeMode,
    setRecipeMode,
    projectRecipe,
    projectedRecipe,
  } = useFolioMode(path);
  const insertionIdRef = useRef(0);
  const [attachmentInsertion, setAttachmentInsertion] = useState<{
    id: number;
    markdown: string;
  } | null>(null);
  const requestAttachmentInsertion = useCallback((markdown: string) => {
    insertionIdRef.current += 1;
    setAttachmentInsertion({ id: insertionIdRef.current, markdown });
  }, []);
  const finishAttachmentInsertion = useCallback((id: number) => {
    setAttachmentInsertion((current) => (current?.id === id ? null : current));
  }, []);

  useEffect(() => {
    setProgress(0);
  }, [setProgress]);

  useEffect(
    () => () => {
      if (pendingProgressFrame.current !== null) {
        cancelAnimationFrame(pendingProgressFrame.current);
      }
    },
    [],
  );

  const folioCode = shortFolio(path);
  const kind = useMemo(
    () => resolveKind({ path, kind: editor.kind, body: editor.bodyMarkdown }),
    [path, editor.kind, editor.bodyMarkdown],
  );
  const isJournalKind = kind === "JOURNAL" || kind === "AI_JOURNAL";
  const presentation = presentationFor(kind);
  const isRecipe = presentation.bodyPresentation === "recipe";
  const recipeParse = useMemo(
    () =>
      isRecipe ? parseRecipeMarkdown(editor.bodyMarkdown, editor.title) : null,
    [editor.bodyMarkdown, editor.title, isRecipe],
  );
  const activeRecipeParse =
    projectedRecipe(editor.editorRevision) ?? recipeParse;
  const recipeDocument =
    activeRecipeParse?.ok === true ? activeRecipeParse.value : null;
  const { session: rawMarkdownSession, ...rawMarkdown } = useRawMarkdownSession(
    {
      path,
      editor,
      onApplied: (markdown) => {
        if (isRecipe) {
          projectRecipe(
            editor.editorRevision,
            parseRecipeMarkdown(markdown, editor.title),
          );
        }
      },
    },
  );
  const encrypted = editor.encrypted === true;
  const encryptionState = editor.encryptionState ?? {
    status: "plain" as const,
    body: editor.bodyMarkdown,
  };
  const {
    surface,
    isAiConversation,
    conversationReadOnly,
    offlineReadOnly,
    bodyProtected,
    locked,
    contentAvailable: restorationAvailable,
    readOnly: restricted,
    bodyReadOnly: bodyRestricted,
    rawAvailable: rawMarkdownAvailable,
  } = resolveFolioSurface({
    bodyPresentation: presentation.bodyPresentation,
    conversationMode,
    recipeMode,
    recipeStructured: activeRecipeParse?.ok === true,
    recipeHasBlockIds:
      isRecipe && containsBlockId(editor.editorValue ?? editor.initialValue),
    isLoading: editor.isLoading,
    error: Boolean(editor.error),
    isDraft: editor.isDraft,
    offline: editor.offline === true,
    readonly: editor.readonly === true,
    generatedChangePending: editor.generatedChangePending === true,
    encrypted,
    encryptionStatus: encryptionState.status,
    journalTodayPending:
      todayJournal.pending && !shouldHoldTodayJournalRedirect(editor),
    rawSessionOpen: rawMarkdownSession !== null,
  });
  const [readingPath, setReadingPath] = useState<string | null>(null);
  const canSwitchMode =
    !mobile && !bodyRestricted && surface === "editor" && !isAiConversation;
  const reading = canSwitchMode && readingPath === path;
  const folioReadOnly = restricted || reading;
  const bodyReadOnly = bodyRestricted || reading;
  const { onEditorUnmount } = useFolioRestoration({
    tabId,
    path,
    available: restorationAvailable,
    rawSessionOpen: rawMarkdownSession !== null,
    editor,
    bodyRef,
    folioEditorRef,
  });
  const { tabQuire, isActiveTab, updateTabPath, closeTab, followMove } =
    useFolioTab({
      tabId,
      path,
      editor,
      todayJournal: todayJournal.target,
      conversationReadOnly,
      bodyRef,
      folioEditorRef,
    });
  const folioProperties = (
    <FolioProperties
      pageId={editor.pageId ?? ""}
      path={path}
      locked={locked}
      readOnly={folioReadOnly}
    />
  );

  // ⌘S / Ctrl-S flushes a save from anywhere in the folio (title, tags,
  // rails) — not just the editor body — and suppresses the browser dialog.
  const saveNow = editor.saveNow;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (!matchesChord(e, SHORTCUTS["folio.save"].chord)) return;
      e.preventDefault();
      if (folioReadOnly) return;
      void saveNow().catch(() => undefined);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [folioReadOnly, saveNow]);

  const onScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    const max = el.scrollHeight - el.clientHeight;
    latestProgress.current = max > 0 ? Math.min(1, el.scrollTop / max) : 0;
    if (pendingProgressFrame.current !== null) return;
    pendingProgressFrame.current = requestAnimationFrame(() => {
      pendingProgressFrame.current = null;
      setProgress(latestProgress.current);
    });
  };

  const computedTags = useMemo(
    () => [...new Set(editor.computedTags)],
    [editor.computedTags],
  );
  const computedTagSet = useMemo(() => new Set(computedTags), [computedTags]);
  const editableTags = useMemo(
    () => editor.tags.filter((tag) => !computedTagSet.has(tag)),
    [computedTagSet, editor.tags],
  );
  const effectiveTags = useMemo(
    () => [...editableTags, ...computedTags],
    [computedTags, editableTags],
  );
  const archiveTagEditor: ArchiveTagEditorProps | undefined =
    bodyProtected && editor.archive
      ? {
          values: editableTags,
          computedValues: computedTags,
          suggestions: tagSuggestions,
          onSuggestionQueryChange: setTagSuggestionQuery,
          suggestionsLoading: tagSuggestionsLoading,
          suggestionsError: tagSuggestionsError,
          onRetrySuggestions: tagSuggestionRequest.refetch,
          onChange: editor.setTags,
          onBlur: () => {
            void Promise.resolve(editor.saveNow()).catch(() => undefined);
          },
        }
      : undefined;
  const inferred = editor.inferred;
  const project = editor.project;

  const currentEditorValue = editor.editorValue ?? editor.initialValue;
  const visibleEditorValue = locked ? EMPTY_EDITOR_VALUE : currentEditorValue;
  const attachmentMarkdown = useMemo(
    () => slateToMarkdown(visibleEditorValue),
    [visibleEditorValue],
  );
  const wordCount = useMemo(
    () => countWordsFromSlate(visibleEditorValue),
    [visibleEditorValue],
  );
  useFooterContext(
    isActiveTab
      ? [
          path,
          ...(wordCount > 0 ? [`${wordCount.toLocaleString()} words`] : []),
        ]
      : null,
  );
  const expandEmbed = useEmbedTocExpander(visibleEditorValue, path);
  const toc = useMemo(
    () => buildToc(visibleEditorValue, expandEmbed),
    [visibleEditorValue, expandEmbed],
  );
  const conversationDiagnostics = useMemo(
    () =>
      isAiConversation
        ? diagnoseConversationMarkdown(editor.bodyMarkdown)
        : null,
    [editor.bodyMarkdown, isAiConversation],
  );
  const addConversationTurn = useCallback(() => {
    if (!folioEditorRef.current) return;
    insertConversationTurn(folioEditorRef.current);
  }, []);
  const { activeIndex, scrollTo } = useScrollSpy(
    bodyRef,
    editor.editorRevision,
    mobile,
  );
  const pageActions = editor.isDraft ? null : (
    <Suspense
      fallback={
        <p className="mb-0 text-[13px] text-mute">Loading page actions…</p>
      }
    >
      <PageActionsMenu
        path={path}
        beforeMutation={editor.saveNow}
        onMoved={(nextPath) => updateTabPath(tabId, nextPath)}
        onArchived={handleArchived}
        archiveOnly={folioReadOnly || locked}
      />
    </Suspense>
  );

  const unavailable = (panel: React.ReactNode) =>
    mobile ? (
      panel
    ) : (
      <DesktopFolioLayout active={isActiveTab} document={panel} />
    );
  if (surface === "journal-today") {
    return unavailable(
      <div className="p-10 text-[13.5px] text-mute">
        Fetching today’s journal…
      </div>,
    );
  }
  if (surface === "loading") {
    return unavailable(
      <div className="p-10 text-[13.5px] text-mute">Fetching {path}…</div>,
    );
  }
  if (surface === "error") {
    // Only a settled 404 means the file is actually gone; any other query
    // error is a load failure the user can retry without losing the tab.
    if (editor.pageNotFound) {
      return unavailable(
        <FolioNotFound path={path} onClose={() => closeTab(tabId)} />,
      );
    }
    // The service worker's offline_uncached 503: the page was never synced
    // to this device, so retrying while still offline can't succeed either.
    // Same panel RouteError shows for a route-level throw of the same shape.
    if (isOfflineUncached(editor.error)) {
      return unavailable(<OfflineUnavailable onRetry={resetErroredQueries} />);
    }
    return unavailable(
      <FolioError
        path={path}
        error={toError(editor.error)}
        onRetry={resetErroredQueries}
        onClose={() => closeTab(tabId)}
      />,
    );
  }
  // The status check only narrows the state type; "locked" implies it.
  if (surface === "locked" && encryptionState.status !== "plain") {
    return unavailable(
      <LockedFolio
        path={path}
        title={editor.title}
        tags={editableTags}
        derivedTags={computedTags}
        state={encryptionState}
        properties={folioProperties}
        pageActions={pageActions}
      />,
    );
  }

  const saveState =
    folioReadOnly && !archiveTagEditor && editor.revisionConflict ? (
      <span className="text-[12.5px] text-hot">Page changed on disk</span>
    ) : (
      <SaveIndicator
        status={editor.saveStatus}
        error={editor.saveError}
        revisionConflict={editor.revisionConflict}
        onReloadAfterConflict={editor.reloadAfterConflict}
        compact={mobile}
      />
    );
  const dossierHeader = (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <span
          data-testid="folio-meta"
          className="inline-flex items-center gap-1 text-[13px] text-mute"
        >
          <span>{kindDisplayLabel(kind)}</span>
          <span aria-hidden className="text-faint">
            {" · "}
          </span>
          <span>
            {editor.updatedAt
              ? `edited ${formatRelativeTime(editor.updatedAt)}`
              : "not saved yet"}
          </span>
        </span>
      </div>
    </>
  );

  const HeaderExtras = presentation.headerExtras;
  const headerExtras = HeaderExtras ? (
    <HeaderExtras
      path={path}
      tabId={tabId}
      isDraft={editor.isDraft}
      pageId={editor.pageId ?? undefined}
      readOnly={
        (folioReadOnly && !editor.generatedChangePending) ||
        editor.offline === true ||
        encrypted ||
        locked
      }
      beginMetadataChange={editor.beginGeneratedChange}
      onMoved={followMove}
    />
  ) : null;

  const documentKey = editor.documentKey ?? path;
  const pageExtras = (
    <>
      {kind === "PROJECT" && project && (
        <div className="mb-4">
          <ProjectOverviewLink project={project} />
        </div>
      )}
      {headerExtras}
    </>
  );
  const document = (
    <>
      {folioReadOnly ? (
        <ReadOnlyPageHeader
          path={path}
          title={editor.title}
          tags={effectiveTags}
          aliases={editor.aliases}
          encrypted={encrypted}
          archive={bodyProtected ? editor.archive : null}
          archiveTagEditor={archiveTagEditor}
          onOpenRawMarkdown={
            mobile && rawMarkdownAvailable && !rawMarkdownSession
              ? rawMarkdown.open
              : undefined
          }
        />
      ) : (
        <div className="max-md:mt-4">
          <PageEditorHeader
            path={path}
            title={editor.title}
            onTitleChange={editor.setTitle}
            readOnlyTitle={presentation.readOnlyTitle?.(path, editor.title)}
            tags={editableTags}
            derivedTags={computedTags}
            tagSuggestions={tagSuggestions}
            onTagSuggestionQueryChange={setTagSuggestionQuery}
            tagSuggestionsLoading={tagSuggestionsLoading}
            tagSuggestionsError={tagSuggestionsError}
            onRetryTagSuggestions={tagSuggestionRequest.refetch}
            onTagsChange={editor.setTags}
            aliases={editor.aliases}
            onAliasesChange={mobile ? editor.setAliases : undefined}
            onSaveNow={editor.saveNow}
            encrypted={encrypted}
            onRequestLock={
              rawMarkdownSession ? undefined : encryptionActions?.lock
            }
            onOpenRawMarkdown={
              mobile && rawMarkdownAvailable && !rawMarkdownSession
                ? rawMarkdown.open
                : undefined
            }
          />
        </div>
      )}
      {mobile && pageExtras}
      <div className="mt-4 empty:hidden">{folioProperties}</div>
      {isAiConversation ? (
        <>
          {rawMarkdownSession ? null : (
            <AiConversationControls
              mode={conversationMode}
              onModeChange={setConversationMode}
              onAddTurn={addConversationTurn}
            />
          )}
          {conversationDiagnostics &&
          (conversationDiagnostics.malformedMarkerLines.length > 0 ||
            conversationDiagnostics.validMarkers === 0) ? (
            <div
              className="my-4 flex flex-wrap items-center justify-between gap-3 bg-hot/5 px-4 py-3 text-[13.5px] leading-[1.5] text-hot"
              role="alert"
            >
              <span className="min-w-0 flex-1">
                {conversationDiagnostics.malformedMarkerLines.length > 0
                  ? `Conversation marker${
                      conversationDiagnostics.malformedMarkerLines.length === 1
                        ? ""
                        : "s"
                    } on line${
                      conversationDiagnostics.malformedMarkerLines.length === 1
                        ? ""
                        : "s"
                    } ${conversationDiagnostics.malformedMarkerLines.join(
                      ", ",
                    )} could not be read. The original text is preserved.`
                  : "This AI conversation has no valid conversation markers. The original Markdown is preserved."}
              </span>
              <Button
                size="sm"
                className="max-md:h-11"
                onPress={() => setConversationMode("edit")}
              >
                Edit
              </Button>
            </div>
          ) : null}
        </>
      ) : null}

      {isRecipe && activeRecipeParse?.ok !== true ? (
        <div
          className="my-4 bg-hot/5 px-4 py-3 text-[13.5px] leading-[1.5] text-hot"
          role="alert"
        >
          The recipe structure could not be read. The original Markdown is
          preserved in the editor below. To restore structured editing, include
          Ingredients, Steps, and Notes once and in that order as headings of
          one consistent level, with bullet ingredients and numbered steps.
          Components may be grouped under headings one level deeper.
        </div>
      ) : null}

      {surface === "raw-markdown" && rawMarkdownSession ? (
        <RawMarkdownEditor
          value={rawMarkdownSession.value}
          diagnostic={rawMarkdownSession.diagnostic}
          onChange={rawMarkdown.change}
          onApply={() => rawMarkdown.apply(rawMarkdownAvailable)}
          onCancel={rawMarkdown.discard}
        />
      ) : (
        <article className="codex-prose mt-5 text-[17px] font-[460] leading-[1.52] tracking-[-0.012em] text-ink-2">
          {offlineReadOnly ? (
            <OfflineBodyNotice />
          ) : bodyProtected ? (
            <ProtectedBodyNotice onUnlock={() => editor.setReadonly(false)} />
          ) : null}
          <WikilinkResolutionProvider path={path}>
            {surface === "recipe" && recipeDocument ? (
              <RecipeFolioBody
                document={recipeDocument}
                mode={recipeMode}
                onModeChange={setRecipeMode}
                onDocumentChange={(nextDocument) => {
                  projectRecipe(editor.editorRevision, {
                    ok: true,
                    sourceFormat: "markdown",
                    value: nextDocument,
                  });
                  editor.setBodyMarkdown(serializeRecipeMarkdown(nextDocument));
                }}
              />
            ) : (
              <ConversationPresentationProvider
                value={{
                  mode: isAiConversation ? conversationMode : "generic",
                  provider: isAiConversation
                    ? editor.conversationProvider
                    : null,
                }}
              >
                <BaseRenderingProvider
                  value={{
                    pagePath: path,
                    readonly: folioReadOnly || editor.encrypted,
                    beginGeneratedChange: editor.beginGeneratedChange,
                    serializeMarkdown: slateToMarkdown,
                  }}
                >
                  <FolioSlateEditor
                    key={`${documentKey}:${editor.editorRevision}`}
                    initialValue={currentEditorValue}
                    protectedPage={encrypted}
                    onUploaded={(attachment) => {
                      editor.attachAttachment(attachment.path);
                      setAttachmentsOpen(true);
                      if (!mobile) {
                        useFolioRails.setState({ inspector: "Files" });
                        useFolioRails
                          .getState()
                          .setCollapsed(FOLIO_RIGHT_RAIL, false);
                      }
                    }}
                    onChange={(value, slateEditor) => {
                      editor.onSlateChange(value, slateEditor);
                      // Text edits cannot change attachment destinations.
                      if (
                        slateEditor.operations.some(
                          (op) =>
                            op.type !== "set_selection" &&
                            op.type !== "insert_text" &&
                            op.type !== "remove_text",
                        )
                      ) {
                        refreshAttachmentDocument((revision) => revision + 1);
                      }
                    }}
                    onSaveNow={editor.saveNow}
                    insertionRequest={attachmentInsertion}
                    onInsertionHandled={finishAttachmentInsertion}
                    readOnly={bodyReadOnly}
                    journalDate={
                      journalDateFromPath(path) ?? aiJournalDateFromPath(path)
                    }
                    editorRef={folioEditorRef}
                    onUnmountSnapshot={onEditorUnmount}
                  />
                </BaseRenderingProvider>
              </ConversationPresentationProvider>
            )}
          </WikilinkResolutionProvider>
        </article>
      )}
    </>
  );

  const details = (
    <InspectorSection label="Properties">
      <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-2 py-2 text-[14px] tabular-nums leading-[1.4]">
        <Prop k="Kind">
          {folioReadOnly ? (
            <span>{kindDisplayLabel(kind)}</span>
          ) : (
            <KindSelect
              value={kind}
              inferred={inferred}
              immutableReason={
                kind === "JOURNAL"
                  ? "Journal kind cannot be changed."
                  : kind === "AI_JOURNAL"
                    ? "AI journal kind cannot be changed."
                    : undefined
              }
              onAssign={(k) =>
                assign.mutate(
                  { params: { path: { path } }, body: { kind: k } },
                  { onSuccess: followMove },
                )
              }
            />
          )}
        </Prop>
        <Prop k="Project">
          {folioReadOnly || isJournalKind || kind === "TASK" ? (
            <span
              title={
                isJournalKind
                  ? "Journal pages cannot join a project."
                  : undefined
              }
            >
              {project ?? "—"}
            </span>
          ) : (
            <ProjectCombo
              key={JSON.stringify([editor.pageId, path, project])}
              value={project}
              options={projects}
              menuTrigger="focus"
              onCreate={ensureProject}
              onAssign={(slug) =>
                assign.mutate(
                  { params: { path: { path } }, body: { project: slug } },
                  { onSuccess: followMove },
                )
              }
              onClear={() =>
                assign.mutate(
                  {
                    params: { path: { path } },
                    body: { clear_project: true },
                  },
                  { onSuccess: followMove },
                )
              }
            />
          )}
        </Prop>
        <Prop k="ID">{folioCode}</Prop>
        <Prop k="Path">
          <span className="break-all text-mute">{path}</span>
        </Prop>
        <Prop k="Protection">
          {folioReadOnly ? (
            <span>{encrypted ? "Encrypted" : "Plaintext"}</span>
          ) : (
            <button
              type="button"
              className={cn(
                "cursor-pointer text-accent hover:underline disabled:cursor-default disabled:text-mute",
                FOCUS_RING_NATIVE,
              )}
              disabled={!editor.pageId}
              onClick={() =>
                setProtectionDialog(encrypted ? "unprotect" : "protect")
              }
            >
              {encrypted ? "Encrypted · remove" : "Plaintext · protect"}
            </button>
          )}
        </Prop>
        <Prop k="Created">{formatAbsoluteDate(editor.createdAt)}</Prop>
        <Prop k="Modified">{formatRelativeTime(editor.updatedAt)}</Prop>
        <Prop k="Words">{wordCount > 0 ? wordCount : "—"}</Prop>
        <Prop k="Tags">
          <span className="text-ink-2">
            {effectiveTags.length > 0 ? effectiveTags.join(" · ") : "—"}
          </span>
        </Prop>
      </dl>
    </InspectorSection>
  );

  const files = (
    <InspectorSection label="Attachments">
      {folioReadOnly ? (
        <p className="m-0 text-[13px] text-mute">
          Switch to Edit to manage attachments.
        </p>
      ) : (
        <>
          <button
            type="button"
            aria-expanded={attachmentsOpen}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between min-h-[34px] text-[14px] font-[650] text-ink hover:bg-hover",
              FOCUS_RING_NATIVE,
            )}
            onClick={() => setAttachmentsOpen((open) => !open)}
          >
            <span>Manage attachments</span>
            <span aria-hidden>{attachmentsOpen ? "⌄" : "›"}</span>
          </button>
          {attachmentsOpen ? (
            <Suspense
              fallback={
                <p className="mt-2 mb-0 text-[13px] text-mute">
                  Loading attachment tools…
                </p>
              }
            >
              <div className="mt-2">
                <AttachmentManager
                  key={documentKey}
                  protectedPage={encrypted}
                  pagePath={path}
                  pageMarkdown={attachmentMarkdown}
                  attachedPaths={editor.attachments}
                  onAttachAttachment={editor.attachAttachment}
                  onInsertMarkdown={requestAttachmentInsertion}
                />
              </div>
            </Suspense>
          ) : null}
        </>
      )}
    </InspectorSection>
  );

  const supplementalDetails = (
    <>
      {(() => {
        const Extras = presentation.metaExtras;
        return Extras ? (
          <InspectorSection label={presentation.metaExtrasLabel ?? "Details"}>
            <Extras path={path} tabId={tabId} isDraft={editor.isDraft} />
          </InspectorSection>
        ) : null;
      })()}

      <InspectorSection label="Organization">
        {editor.isDraft ? (
          <p className="m-0 text-[13px] text-mute">
            Save this page before moving or archiving it.
          </p>
        ) : folioReadOnly ? (
          <div className="grid gap-2">
            <p className="m-0 text-[13px] text-mute">
              Switch to Edit to move this page. Archiving remains available.
            </p>
            {pageActions}
          </div>
        ) : (
          <>
            <button
              type="button"
              aria-expanded={organizationOpen}
              className={cn(
                "flex w-full cursor-pointer items-center justify-between min-h-[34px] text-[14px] font-[650] text-ink hover:bg-hover",
                FOCUS_RING_NATIVE,
              )}
              onClick={() => setOrganizationOpen((open) => !open)}
            >
              <span>Page actions</span>
              <span aria-hidden>{organizationOpen ? "⌄" : "›"}</span>
            </button>
            {organizationOpen ? (
              <Suspense
                fallback={
                  <p className="mt-2 mb-0 text-[13px] text-mute">
                    Loading path tools…
                  </p>
                }
              >
                <div className="mt-2 grid gap-2">
                  {pageActions}
                  <FolderActionsMenu
                    beforeMutation={editor.saveNow}
                    onMoved={(source, destination) => {
                      if (path === source || path.startsWith(`${source}/`)) {
                        updateTabPath(
                          tabId,
                          `${destination}${path.slice(source.length)}`,
                        );
                      }
                    }}
                    onDeleted={(source) => {
                      if (path === source || path.startsWith(`${source}/`)) {
                        runWorkspaceTransition(() => {
                          closeTab(tabId);
                          if (mobile) void navigate({ to: "/" });
                        });
                      }
                    }}
                  />
                </div>
              </Suspense>
            ) : null}
          </>
        )}
      </InspectorSection>
    </>
  );

  const contents = (
    <InspectorSection label="On this page">
      {toc.length === 0 ? (
        <p className="m-0 text-[13px] text-mute">No headings yet.</p>
      ) : (
        <nav aria-label="On this page" className="flex flex-col">
          {toc.map((h, i) => {
            const active = i === activeIndex;
            return (
              <button
                key={h.number}
                type="button"
                onClick={() => scrollTo(i)}
                aria-current={active ? "location" : undefined}
                className={cn(
                  "min-h-[34px] cursor-pointer truncate border-b border-rule text-left text-[14px] hover:bg-hover",
                  active ? "font-bold text-ink" : "text-mute hover:text-ink",
                  FOCUS_RING_NATIVE,
                )}
                style={{ paddingLeft: (h.depth - 1) * 14 }}
              >
                {h.text}
              </button>
            );
          })}
        </nav>
      )}
    </InspectorSection>
  );

  const similarItems = similar?.items ?? [];
  const unlinked = unlinkedMentions ?? [];
  // The index returns one row per link; the rail shows one card per source,
  // and never the page itself (its own aliases index as property links).
  const linkedFrom = (backlinks ?? []).filter(
    (b, i, all) =>
      b.source_path !== path &&
      all.findIndex((o) => o.source_path === b.source_path) === i,
  );
  const calendar = (
    <FolioCalendarSection
      path={path}
      kind={editor.kind}
      createdAt={editor.createdAt}
    />
  );
  const relationships = (
    <>
      <InspectorSection label="Linked from" caption={String(linkedFrom.length)}>
        {linkedFrom.length === 0 ? (
          <p className="m-0 text-[13px] text-mute">No pages link here yet.</p>
        ) : (
          <div className="flex flex-col gap-0">
            {linkedFrom.map((b) => (
              <RailLinkEntry
                key={b.source_path}
                path={b.source_path}
                title={b.source_title || b.source_path}
                context={b.context}
                needles={[...b.target_raw.split("|"), editor.title ?? ""]}
              />
            ))}
          </div>
        )}
      </InspectorSection>

      {unlinked.length > 0 ? (
        <InspectorSection
          label="Unlinked mentions"
          caption={String(unlinked.length)}
        >
          <div className="flex flex-col gap-0">
            {unlinked.map((m) => (
              <RailLinkEntry
                key={m.source_path}
                path={m.source_path}
                title={m.source_title || m.source_path}
                context={m.context}
                needles={[m.matched]}
              />
            ))}
          </div>
        </InspectorSection>
      ) : null}

      <InspectorSection
        label="Links out"
        caption={String(visibleOutlinks.length)}
      >
        <LinkList
          empty="No outbound links yet."
          items={visibleOutlinks.map((o) => ({
            path: o.target_path,
            title: o.target_raw || o.target_path,
          }))}
        />
      </InspectorSection>

      {!editor.isDraft &&
      !encrypted &&
      editor.kind === "MEETING" &&
      effectiveTags.includes("1:1") ? (
        <MeetingHistory path={path} />
      ) : null}

      {similarItems.length > 0 ? (
        <InspectorSection label="Similar" caption={String(similarItems.length)}>
          <LinkList
            empty=""
            items={similarItems.map((s) => ({
              path: s.path,
              title: s.title || s.path,
            }))}
          />
        </InspectorSection>
      ) : null}
    </>
  );

  const protection =
    !folioReadOnly && protectionDialog && editor.pageId ? (
      <Suspense fallback={null}>
        <NoteProtectionDialog
          mode={protectionDialog}
          page={{
            id: editor.pageId,
            path,
            title: editor.title,
            tags: editor.tags ?? [],
          }}
          saveNow={editor.saveNow}
          getPlaintext={editor.getPlaintext}
          getRevision={editor.getRevision}
          onComplete={() => setProtectionDialog(null)}
          onDismiss={() => setProtectionDialog(null)}
        />
      </Suspense>
    ) : null;
  const overlays = (
    <>
      {protection}
      {rawMarkdownSession ? (
        <RawMarkdownNavigationGuard
          dirty={rawMarkdown.dirty}
          onLeave={rawMarkdown.discard}
        />
      ) : null}
    </>
  );

  const modes = (
    <div className="ml-auto flex items-center gap-2">
      {(editor.saveStatus === "error" || editor.revisionConflict) && saveState}
      {rawMarkdownAvailable && !rawMarkdownSession && !reading ? (
        <RawMarkdownButton onPress={rawMarkdown.open} />
      ) : null}
      {canSwitchMode ? (
        <div className="relative flex h-7 items-center">
          {reading ? (
            <BookOpen size={16} aria-hidden />
          ) : (
            <Pencil size={16} aria-hidden />
          )}
          <select
            aria-label="Page mode"
            value={reading ? "read" : "edit"}
            onChange={(event) =>
              setReadingPath(event.target.value === "read" ? path : null)
            }
            className={cn(
              "cursor-pointer appearance-none bg-ground pl-2 pr-5 hover:bg-hover",
              FOCUS_RING_NATIVE,
            )}
          >
            <option value="edit">Editing</option>
            <option value="read">Reading</option>
          </select>
          <ChevronDown
            aria-hidden
            size={15}
            className="pointer-events-none absolute right-0"
          />
        </div>
      ) : (
        <span>
          {rawMarkdownSession
            ? "Raw Markdown"
            : folioReadOnly
              ? "Reading"
              : "Editing"}
        </span>
      )}
    </div>
  );

  return (
    <PageAttachmentGallery
      key={documentKey}
      pagePath={path}
      markdown={attachmentMarkdown}
      attachedPaths={editor.attachments}
    >
      {mobile ? (
        <MobileFolioLayout
          header={dossierHeader}
          document={
            <div
              ref={bodyRef}
              onScroll={onScroll}
              className="cl-noscroll h-full overflow-y-auto px-4 pt-1 pb-10"
            >
              {document}
              {surface !== "raw-markdown" && <PageAttachmentSection />}
            </div>
          }
          details={
            <>
              {details}
              {supplementalDetails}
              {files}
            </>
          }
          relationships={relationships}
          contents={contents}
          onBack={onMobileBack}
          group={
            tabQuire
              ? { name: tabQuire.name, color: quireColorVar(tabQuire.color) }
              : null
          }
          status={saveState}
          linkedCount={linkedFrom.length}
        />
      ) : (
        <DesktopFolioLayout
          active={isActiveTab}
          document={document}
          tools={modes}
          inspector={{
            Page: (
              <>
                {contents}
                {details}
                {!folioReadOnly && (
                  <TagInput
                    label="Aliases"
                    values={editor.aliases}
                    onChange={editor.setAliases}
                    onBlur={() => {
                      void Promise.resolve(editor.saveNow()).catch(
                        () => undefined,
                      );
                    }}
                    placeholder="Add alias..."
                  />
                )}
                {pageExtras}
                {calendar}
                {supplementalDetails}
              </>
            ),
            Links: relationships,
            Files: (
              <>
                {surface !== "raw-markdown" && <PageAttachmentSection />}
                {files}
              </>
            ),
          }}
          bodyRef={bodyRef}
          onScroll={onScroll}
        />
      )}
      {overlays}
    </PageAttachmentGallery>
  );
}

// Shares the editor's page/revision key so a pending drop cannot outlive its body.
function FolioSlateEditor({
  protectedPage,
  onUploaded,
  ...props
}: SlateEditorProps & {
  protectedPage: boolean;
  onUploaded: (attachment: AttachmentInfo) => void;
}) {
  const { uploadFiles, feedback } = useAttachmentDropUpload({
    protectedPage,
    onUploaded,
    disabled: props.readOnly,
  });
  return (
    <>
      <SlateEditor {...props} onFilesDrop={uploadFiles} />
      {feedback}
    </>
  );
}

/** Width of a panel docked in the right column (the base embed inspector). */
const DOCK_WIDTH = 400;

function subscribeViewport(notify: () => void) {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

const viewportWidth = () => window.innerWidth;
const STUB = 32;

function DesktopFolioLayout({
  document,
  inspector,
  bodyRef,
  onScroll,
  tools,
  active,
}: {
  document: React.ReactNode;
  inspector?: React.ComponentProps<typeof FolioInspector>["panels"];
  bodyRef?: React.RefObject<HTMLDivElement | null>;
  onScroll?: () => void;
  tools?: React.ReactNode;
  active: boolean;
}) {
  const viewport = useSyncExternalStore(subscribeViewport, viewportWidth);
  const left = useCollapsibleRail({
    storageKey: FOLIO_LEFT_RAIL,
    side: "left",
    defaultWidth: Math.min(224, Math.max(190, Math.round(viewport * 0.15))),
    min: 180,
    max: 480,
  });
  const right = useCollapsibleRail({
    storageKey: FOLIO_RIGHT_RAIL,
    side: "right",
    defaultWidth: Math.min(320, Math.max(276, Math.round(viewport * 0.21))),
    min: 220,
    max: 480,
  });
  const column = useReadingColumn();
  const rightDock = useFolioDock((s) => s.rightDock);
  const preferred = useFolioRails((s) => s.preferred);
  const selected = useFolioRails((s) => s.inspector);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  // On narrow desktops one rail gives way to the last one explicitly opened.
  // This does not touch either saved width or collapsed preference.
  const crowded =
    inspector &&
    !left.collapsed &&
    (rightDock || !right.collapsed) &&
    viewport - left.width - (rightDock ? DOCK_WIDTH : right.width) < 500;
  const forced = crowded
    ? rightDock || preferred === FOLIO_RIGHT_RAIL
      ? FOLIO_LEFT_RAIL
      : FOLIO_RIGHT_RAIL
    : null;
  useLayoutEffect(() => {
    if (!active) return;
    useFolioRails.setState({ forced });
    return () => useFolioRails.setState({ forced: null });
  }, [active, forced]);
  const hideLeft = left.collapsed || forced === FOLIO_LEFT_RAIL;
  const hideRight = right.collapsed || forced === FOLIO_RIGHT_RAIL;
  // Don't start metadata queries for a collapsed inspector. After the first
  // opening keep its form state alive across collapse and dock changes.
  const [inspected, setInspected] = useState(false);
  if (inspector && !hideRight && !rightDock && !inspected) setInspected(true);
  const maxRail = viewport - STUB - 320;
  const lw = hideLeft ? STUB : Math.min(maxRail, left.width);
  const rw = !inspector
    ? 0
    : rightDock
      ? DOCK_WIDTH
      : hideRight
        ? STUB
        : Math.min(maxRail, right.width);

  return (
    <div
      className="grid h-full min-h-0 min-w-0 grid-rows-[minmax(0,1fr)]"
      style={{ gridTemplateColumns: `${lw}px minmax(0,1fr) ${rw}px` }}
    >
      <PageRail inFolio collapsed={hideLeft} onToggle={left.toggle}>
        {active && <Sheaf />}
        <Resizer onPointerDown={left.onResizeStart} side="right" />
      </PageRail>
      {inspector ? (
        <div
          className="relative flex min-h-0 min-w-0 flex-col"
          ref={column.paneRef}
          style={
            column.available > 0
              ? ({
                  "--folio-pane-w": `${Math.round(column.available)}px`,
                } as CSSProperties)
              : undefined
          }
        >
          <div className="relative z-20 mx-4 flex min-h-[38px] flex-wrap items-center justify-between gap-x-2 border-b border-rule bg-ground text-[13.5px] font-[650] tracking-[-0.01em] text-ink">
            <div ref={setHost} />
            {tools}
          </div>
          <div
            ref={bodyRef}
            onScroll={onScroll}
            className="cl-noscroll min-h-0 flex-1 overflow-auto"
          >
            <div
              className="mx-auto px-[28px] pt-6 pb-12"
              style={{ maxWidth: `${column.width}px` }}
            >
              <FolioToolbarHost value={host}>{document}</FolioToolbarHost>
            </div>
          </div>
          <div
            className="pointer-events-none absolute top-[38px] bottom-0 left-1/2 z-10"
            style={{ transform: `translateX(${column.width / 2 - 8}px)` }}
          >
            <div className="pointer-events-auto relative h-full">
              <ReadingColumnResizer
                width={column.width}
                onWidth={column.setWidth}
                onReset={column.reset}
                onDragStart={column.onDragStart}
              />
            </div>
          </div>
        </div>
      ) : (
        <div className="min-h-0 min-w-0 overflow-auto">{document}</div>
      )}
      {inspector && (
        <div
          data-folio-dock-slot={rightDock || undefined}
          className="relative min-h-0 min-w-0"
        >
          {!rightDock && hideRight && <InspectorStub onExpand={right.toggle} />}
          {inspected && (
            <aside
              aria-label="Page inspector"
              hidden={rightDock || hideRight}
              className="relative h-full min-w-0 border-l border-keyline"
            >
              <Resizer onPointerDown={right.onResizeStart} side="left" />
              <FolioInspector
                panels={inspector}
                selected={selected}
                onSelect={(inspector) => useFolioRails.setState({ inspector })}
                onHide={right.toggle}
              />
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

function InspectorSection({
  label,
  caption,
  children,
}: {
  label: string;
  caption?: string;
  children: React.ReactNode;
}) {
  return (
    <section className="min-w-0">
      <div className="flex min-h-9 items-center justify-between gap-2 border-b border-keyline">
        <h2 className="text-[17px] font-[850] leading-[1.1] tracking-[-0.035em] text-ink">
          {label}
        </h2>
        {caption && (
          <span
            data-section-caption
            className="text-[14px] font-bold tabular-nums"
          >
            {caption}
          </span>
        )}
      </div>
      <div data-section-body className="[&>p]:pt-2">
        {children}
      </div>
    </section>
  );
}

type ArchiveTagEditorProps = {
  values: string[];
  computedValues: string[];
  suggestions: string[];
  onSuggestionQueryChange: (query: string) => void;
  suggestionsLoading: boolean;
  suggestionsError: Error | null;
  onRetrySuggestions: () => void;
  onChange: (tags: string[]) => void;
  onBlur: () => void;
};

function ReadOnlyPageHeader({
  path,
  title,
  tags,
  aliases,
  archive,
  archiveTagEditor,
  encrypted,
  onOpenRawMarkdown,
}: {
  path: string;
  title: string;
  tags: string[];
  aliases: string[];
  archive: NonNullable<PageMeta["archive"]> | null;
  archiveTagEditor?: ArchiveTagEditorProps;
  encrypted: boolean;
  onOpenRawMarkdown?: () => void;
}) {
  const displayTitle = title || path.split("/").pop() || path;
  return (
    <section
      aria-label="Page metadata"
      className="max-md:mt-4 max-md:flex max-md:flex-col max-md:gap-3"
    >
      {encrypted ? (
        <span className="mb-2 block text-[13px] text-mute">Encrypted</span>
      ) : null}
      <div className="flex items-start gap-2">
        <h1 className="-ml-0.5 min-w-0 w-full flex-1 break-words text-[52px] font-black leading-[1.08] tracking-[-0.04em] text-ink max-md:text-[38px]">
          {displayTitle}
        </h1>
        {onOpenRawMarkdown ? (
          <div className="flex shrink-0 items-center gap-1 pt-3 max-md:pt-0">
            <RawMarkdownButton onPress={onOpenRawMarkdown} />
          </div>
        ) : null}
      </div>
      {archive?.snapshot_hash ? (
        <Link
          to="/archive/$"
          params={{ _splat: path }}
          className={cn(
            "mt-3 inline-block text-[14px] text-ink underline underline-offset-4",
            FOCUS_RING_NATIVE,
          )}
        >
          View archived snapshot
        </Link>
      ) : null}
      {archiveTagEditor ? (
        <TagInput
          label="Tags"
          ariaLabel="Archive tags"
          values={archiveTagEditor.values}
          readOnlyValues={archiveTagEditor.computedValues}
          suggestions={archiveTagEditor.suggestions}
          onSuggestionQueryChange={archiveTagEditor.onSuggestionQueryChange}
          suggestionsLoading={archiveTagEditor.suggestionsLoading}
          suggestionsError={archiveTagEditor.suggestionsError}
          onRetrySuggestions={archiveTagEditor.onRetrySuggestions}
          onChange={archiveTagEditor.onChange}
          onBlur={archiveTagEditor.onBlur}
          placeholder="Add tag..."
        />
      ) : null}
      {!archiveTagEditor || aliases.length > 0 ? (
        <dl className="mt-2 grid gap-2 text-[14px]">
          {!archiveTagEditor ? (
            <div className="flex flex-wrap items-baseline gap-2">
              <dt className="text-mute">Tags</dt>
              <dd className="m-0 flex flex-wrap gap-1.5 text-ink-2">
                {tags.length > 0
                  ? tags.map((tag) => (
                      <span
                        key={tag}
                        className="font-bold leading-5 before:content-['#']"
                      >
                        {tag}
                      </span>
                    ))
                  : "—"}
              </dd>
            </div>
          ) : null}
          {aliases.length > 0 ? (
            <div className="flex flex-wrap items-baseline gap-2">
              <dt className="text-mute">Aliases</dt>
              <dd className="m-0 flex flex-wrap gap-1.5 text-ink-2">
                {aliases.map((alias) => (
                  <span key={alias} className="leading-5">
                    {alias}
                  </span>
                ))}
              </dd>
            </div>
          ) : null}
        </dl>
      ) : null}
    </section>
  );
}

function OfflineBodyNotice() {
  return (
    <div
      role="status"
      className="mb-6 flex items-center gap-3 bg-sink px-4 py-3 text-[13.5px] text-ink-2"
    >
      <span>
        Offline — read only. Edits resume when the connection returns.
      </span>
    </div>
  );
}

function ProtectedBodyNotice({ onUnlock }: { onUnlock: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <div
      role="status"
      className="mb-6 flex items-center justify-between gap-3 bg-sink px-4 py-3 text-[13.5px] text-ink-2"
    >
      <span>
        This page is a captured archive. Its body is kept as captured so the
        recorded content hash stays true.
      </span>
      <Button
        variant="secondary"
        size="sm"
        className="shrink-0"
        isDisabled={busy}
        onPress={async () => {
          setBusy(true);
          try {
            onUnlock();
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Unlocking\u2026" : "Edit anyway"}
      </Button>
    </div>
  );
}

function InspectorStub({ onExpand }: { onExpand: () => void }) {
  return (
    <div className="flex h-full justify-end border-l border-keyline pt-[3px]">
      <button
        type="button"
        onClick={onExpand}
        aria-label="Show right sidebar"
        title={`Show inspector ${formatChord(SHORTCUTS["folio.toggleRight"].chord)}`}
        className={cn(
          "flex size-8 cursor-pointer items-center justify-center text-mute hover:bg-hover hover:text-ink",
          FOCUS_RING_NATIVE,
        )}
      >
        <PanelRightOpen size={16} aria-hidden />
      </button>
    </div>
  );
}

function Resizer({
  onPointerDown,
  side,
}: {
  onPointerDown: (e: React.PointerEvent) => void;
  side: "left" | "right";
}) {
  return (
    <div
      onPointerDown={onPointerDown}
      className={cn(
        "absolute top-0 z-20 h-full w-[4px] touch-none cursor-col-resize hover:bg-ink",
        side === "left" ? "left-0" : "right-0",
      )}
      aria-hidden
    />
  );
}

/** One Properties row: a muted term and its value. */
function Prop({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-mute">{k}</dt>
      <dd className="m-0 flex min-w-0 items-center text-ink">{children}</dd>
    </>
  );
}

function RailLinkEntry({
  path,
  title,
  context,
  needles,
}: {
  path: string;
  title: string;
  context: string | null | undefined;
  needles: string[];
}) {
  return (
    <CLink
      path={path}
      className={cn(
        "cl-link-plain flex flex-col gap-[3px] border-b border-rule py-2.5 hover:bg-hover",
        FOCUS_RING_NATIVE,
      )}
    >
      <span
        data-link-title
        className="text-[15px] font-[750] leading-[1.3] text-ink"
      >
        {title}
      </span>
      {context ? (
        <span
          data-link-snippet
          className="text-[13.5px] leading-[18px] text-mute"
        >
          {highlightMatch(plainWikiText(context), needles)}
        </span>
      ) : null}
    </CLink>
  );
}

function LinkList({
  items,
  empty,
}: {
  items: { path: string; title: string }[];
  empty: string;
}) {
  if (items.length === 0) {
    return empty ? <p className="m-0 text-[13px] text-mute">{empty}</p> : null;
  }
  return (
    <div className="flex flex-col">
      {items.map((it) => (
        <CLink
          key={it.path}
          path={it.path}
          className={cn(
            "cl-link-plain flex min-h-[34px] min-w-0 items-center justify-between gap-2 border-b border-rule text-[14px] font-[650] text-ink hover:bg-hover",
            FOCUS_RING_NATIVE,
          )}
        >
          <span className="truncate" title={it.path}>
            {it.title}
          </span>
          <ArrowUpRight aria-hidden size={18} className="shrink-0" />
        </CLink>
      ))}
    </div>
  );
}
