import { Link } from "@tanstack/react-router";
import { ChevronDown, ChevronRight, Settings } from "lucide-react";
import {
  forwardRef,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  Aggregate,
  BaseDetailResponse,
  GroupResult,
  PropertyType,
  QueryRow,
} from "#/api/bases";
import { FooterControls } from "#/components/codex/FooterControls";
import { Tick } from "#/components/codex/Tick";
import { Button, buttonStyles } from "#/components/ui/button";
import {
  type DataColumn,
  DataTable,
  type RowSelectionState,
  type SortDirection,
} from "#/components/ui/data-table";
import { Menu, MenuItem, MenuTrigger } from "#/components/ui/menu";
import { Switch } from "#/components/ui/switch";
import { useTableCompact } from "#/hooks/useTableCompact";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { ArchiveRowDialog } from "./ArchiveRowDialog";
import { BaseBoard, boardGroups } from "./BaseBoard";
import { BaseBulkActions } from "./BaseBulkActions";
import { BaseCsvActions } from "./BaseCsvActions";
import { BaseHeaderMenu } from "./BaseHeaderMenu";
import { BaseMemberDraft } from "./BaseMemberDraft";
import { BaseMetrics, formatAggregateValue, rowColor } from "./BaseMetrics";
import {
  FilterPicker,
  GroupPicker,
  type PickerColumn,
  SortPicker,
} from "./BasePickers";
import {
  CellContextTrigger,
  RowActionsButton,
  type RowContextTarget,
  type RowMenuActions,
  type RowMenuCell,
} from "./BaseRowMenu";
import { BaseTableCell, SYSTEM_COLUMNS } from "./BaseTableCell";
import type {
  BaseTableMembers,
  BaseTableOverrides,
  BaseTableStatus,
  BaseTableViewModel,
  BaseTableViewReady,
} from "./base-table-model";
import { type CellValue, formatCellValue } from "./cells/types";
import { columnWidthsKey } from "./column-widths";
import { canGroup, canSort, GROUPABLE_SYSTEM_FIELDS } from "./definition-model";
import { FieldsPopover } from "./FieldsPopover";
import { groupCollapseKey, groupIdentity } from "./group-collapse";
import { asciiCaseFold, presentationFieldIdentity } from "./local-validation";
import { useIdentifiedRows } from "./ordered-list";
import { orderedOptions } from "./property-options";
import {
  builtInFieldLabel,
  effectiveProperties,
  propertyKey,
} from "./property-schema";
import {
  headerFilterPresets,
  headerOptionOverflow,
  quickFilterType,
} from "./quick-filters";
import { SaveRowTemplateDialog } from "./SaveRowTemplateDialog";
import { useColumnWidths } from "./useColumnWidths";
import { useGroupCollapse } from "./useGroupCollapse";
import type { OverridesSaveState } from "./useViewOverrides";
import { ViewOverridesStrip } from "./ViewOverridesStrip";
import {
  EMPTY_OVERRIDES,
  movedColumnOrder,
  orderColumns,
} from "./view-overrides";

const EMPTY_AGGREGATES: readonly Aggregate[] = [];
const DEFAULT_COLUMNS = ["title"];
const IDLE_SAVE: OverridesSaveState = { phase: "idle" };
const NO_MEMBERS: Partial<BaseTableMembers> = {};
const NO_OVERRIDES: Partial<BaseTableOverrides> = {};
const noop = () => {};
/** Default column widths in pixels; the title fills what is left. */
const COLUMN_WIDTH = 160;
const BODY_WIDTH = 280;
const TITLE_MIN_WIDTH = 200;

function defaultColumnWidth(column: string): number {
  return column === "body" ? BODY_WIDTH : COLUMN_WIDTH;
}

export interface BaseTableViewHandle {
  /**
   * Focuses the active saved-view button, falling back to the first rendered
   * grid when the view switcher has no enabled control.
   */
  focusEntry(): boolean;
  /** Focuses one row's title button; false when that row is not rendered. */
  focusRow(rowId: string): boolean;
}

export interface BaseTableViewProps {
  model: BaseTableViewModel;
  /** The standalone `/bases/$slug` screen: serif header, Compact switch,
   *  view pickers and footer context. Embeds never set it. */
  screen?: boolean;
  /** Compact folds the Base chrome into one toolbar for an embedded view. */
  chrome?: "full" | "compact";
  /** Controls owned by the surface hosting the table, shown in its toolbar. */
  toolbarActions?: ReactNode;
}

interface ReadyBaseTableViewProps extends Omit<BaseTableViewProps, "model"> {
  model: BaseTableViewReady;
}

/** The row whose title takes focus once an archived row leaves the output. */
interface ArchiveFocusRequest {
  removedRowId: string;
  nextRowId: string | undefined;
}

interface ActiveCell {
  rowId: string;
  column: string;
  view: string;
}
interface ForwardFocusRequest {
  token: number;
  view: string;
  rowId: string;
  node: HTMLButtonElement | null;
  ref: (node: HTMLButtonElement | null) => void;
}

interface CreatedFocusRequest {
  id: string;
  view: string;
}

function aggregateLabel(
  definition: BaseDetailResponse,
  viewName: string,
  index: number,
): string {
  const equivalentViewName = asciiCaseFold(viewName);
  const view = definition.views?.find(
    (candidate) => asciiCaseFold(candidate.name) === equivalentViewName,
  );
  const agg = view?.aggregates?.[index];
  if (!agg) return "";
  return agg.field ? `${agg.fn}(${agg.field})` : agg.fn;
}

/** One chip per aggregate value: `${label} ${formattedValue}`, keyed by the
 * view's aggregate identity so it survives reorders. Shared by group headers
 * and the flat-output Totals footer. */
function AggregateChips({
  values,
  definition,
  viewName,
  rows,
}: {
  values: readonly unknown[];
  definition: BaseDetailResponse;
  viewName: string;
  /** `displayAggregateRows` — stable per-index identity for the key. */
  rows: readonly { id: string }[];
}) {
  return (
    <>
      {values.map((value, index) => {
        const label = aggregateLabel(definition, viewName, index);
        const aggregateRow = rows[index];
        const aggregate = definition.views?.find(
          (view) => asciiCaseFold(view.name) === asciiCaseFold(viewName),
        )?.aggregates?.[index];
        const formatted = formatAggregateValue(
          value,
          aggregate,
          definition.properties,
        );
        return (
          <span
            key={aggregateRow?.id ?? `aggregate-${index}`}
            className="inline-flex h-6 items-center gap-1.5 rounded-full bg-sink px-2.5 text-[12px] text-ink-2 tabular-nums"
          >
            {label} {formatted}
          </span>
        );
      })}
    </>
  );
}

/** How near the end of the loaded rows counts as approaching it. */
const APPROACH_PX = 240;
/** A compact embed is a block in someone's document, not a page of its own. */
const VIEWPORT_CLASS = "max-h-[26rem] overflow-auto";

interface ScrollViewportProps {
  enabled: boolean;
  /** Ask for the next window when the content is too short to scroll. Off while
   * groups are folded: folded rows add no height, so autofill would page the
   * whole base. Scroll-driven loading stays live. */
  autofill?: boolean;
  onApproachEnd(): void;
  children: ReactNode;
}

/** Bounds a compact embed's height and reports when the reader nears the end
 * of what has been loaded, so the next window can be fetched before they get
 * there. Full-chrome tables render their rows in the page, unwrapped. */
function ScrollViewport({
  enabled,
  autofill = true,
  onApproachEnd,
  children,
}: ScrollViewportProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const approach = useRef(onApproachEnd);
  approach.current = onApproachEnd;

  const check = useCallback((node: HTMLElement) => {
    const remaining = node.scrollHeight - node.scrollTop - node.clientHeight;
    if (remaining <= APPROACH_PX) approach.current();
  }, []);

  // A window shorter than the viewport leaves nothing to scroll, so the next
  // one has to be asked for without a scroll event.
  useEffect(() => {
    const node = ref.current;
    // A zero height is an unmeasured viewport, not an empty one.
    if (!enabled || !autofill || !node || node.clientHeight === 0) return;
    if (node.scrollHeight <= node.clientHeight) approach.current();
  });

  if (!enabled) return children;
  return (
    <div
      ref={ref}
      data-testid="base-table-scroller"
      className={VIEWPORT_CLASS}
      onScroll={(event) => check(event.currentTarget)}
    >
      {children}
    </div>
  );
}

/** What a table that cannot render yet says instead. The standalone screen
 * speaks of a base; an embed keeps its own actions beside the message so it
 * can still be edited or removed. */
function BaseTableStatusMessage({
  model,
  screen,
  toolbarActions,
}: {
  model: BaseTableStatus;
  screen: boolean;
  toolbarActions: ReactNode;
}) {
  if (screen) {
    return model.status === "loading" ? (
      <p className="p-4 text-[13px] text-mute">Loading…</p>
    ) : (
      <p className="p-4 text-[13px] text-mute">
        No base named “{model.slug}” (or it declares no views).
      </p>
    );
  }
  const message =
    model.status === "loading" ? (
      <p role="status" className="p-4 text-[13px] text-mute">
        Loading Base embed…
      </p>
    ) : (
      <p role="alert" className="p-4 text-[13px] text-mute">
        No Base named “{model.slug}” is available. Edit the embed to choose a
        saved Base and view.
      </p>
    );
  return toolbarActions === undefined ? (
    message
  ) : (
    <div className="flex flex-wrap items-center justify-between gap-2">
      {message}
      <span className="flex items-center gap-1.5">{toolbarActions}</span>
    </div>
  );
}

/**
 * A Base table over its model: the status message until the definition is
 * ready, then the grid. Purely presentational — data and commits flow through
 * the model (`useBaseTableController` builds it, `readOnlyModel` for previews).
 */
export const BaseTableView = forwardRef<
  BaseTableViewHandle,
  BaseTableViewProps
>(function BaseTableView({ model, ...presentation }, ref) {
  if (model.status !== "ready") {
    return (
      <BaseTableStatusMessage
        model={model}
        screen={presentation.screen ?? false}
        toolbarActions={presentation.toolbarActions}
      />
    );
  }
  return <ReadyBaseTableView ref={ref} model={model} {...presentation} />;
});

/**
 * The Base data grid: one `DataTable` per (group of) rows, column
 * sorting mapped to ordered query sort keys, group header rows carrying
 * aggregate chips.
 */
const ReadyBaseTableView = forwardRef<
  BaseTableViewHandle,
  ReadyBaseTableViewProps
>(function ReadyBaseTableView(
  { model, chrome = "full", screen = false, toolbarActions },
  ref,
) {
  const {
    definition,
    readOnly = false,
    configureSlug,
    query: {
      activeView,
      output,
      error: viewError,
      loading: viewLoading,
      sort,
      onViewChange,
      onSortChange,
      search = "",
      searchApplied = "",
      onSearchChange,
    },
    rowActions: {
      onOpenPage,
      onCommitCell,
      onMoveCard,
      onAddGroup,
      onOpenPageInNewTab,
      onCopyWikilink,
      onCopyValue,
      onDuplicateRow,
      onArchiveRow,
      onSaveTemplate,
      error: rowActionError,
    },
    window: rowWindow,
  } = model;
  const {
    capability: memberCapability,
    draftFields: memberDraftFields = [],
    titleTemplate: memberTitleTemplate,
    draftOpen: memberDraftOpen = false,
    saving: memberSaving = false,
    diagnostics: memberDiagnostics = [],
    error: memberError,
    notice: memberNotice,
    projects = [],
    focusCreatedId,
    onAdd: onAddMember,
    onSave: onSaveMember,
    onCancel: onCancelMember,
    onEdit: onMemberEdit,
    onCreatedRowFocused,
  } = model.members ?? NO_MEMBERS;
  const {
    state: overrides = EMPTY_OVERRIDES,
    save: overridesSave = IDLE_SAVE,
    onAddQuickFilter,
    onRemoveQuickFilter,
    onSetGroup,
    onHideColumn,
    onShowColumn,
    onShowHiddenColumns,
    onReorderColumns,
    onResetColumnOrder,
    onClear: onClearOverrides,
    onSave: onSaveOverrides,
    onReloadDefinition,
  } = model.overrides ?? NO_OVERRIDES;
  const [templateTarget, setTemplateTarget] = useState<QueryRow | null>(null);
  const [initialTemplate, setInitialTemplate] = useState<string>();
  const [initialGroup, setInitialGroup] = useState<{
    key: string;
    value: CellValue;
  }>();
  const totalsLabelId = useId();
  const compact = chrome === "compact";
  // Embeds are always dense (user ruling); the screen follows its switch.
  const [compactRows, setCompactRows] = useTableCompact("bases", false);
  const dense = !screen || compactRows;
  const equivalentActiveView = asciiCaseFold(activeView);
  const view = definition.views?.find(
    (candidate) => asciiCaseFold(candidate.name) === equivalentActiveView,
  );
  const board = view?.layout === "board";
  const { rows: displayAggregateRows } = useIdentifiedRows(
    view?.aggregates ?? EMPTY_AGGREGATES,
    "table-aggregate",
  );
  const savedColumns =
    view?.columns && view.columns.length > 0 ? view.columns : DEFAULT_COLUMNS;
  // Reorder applies before hiding: hidden columns keep their slots.
  const columnOrder = overrides.columnOrder;
  const columns = useMemo(
    () => orderColumns(savedColumns, columnOrder),
    [savedColumns, columnOrder],
  );
  const hiddenColumns = overrides.hiddenColumns;
  const visibleColumns = useMemo(
    () => columns.filter((column) => !hiddenColumns.includes(column)),
    [columns, hiddenColumns],
  );
  const columnWidths = useColumnWidths(
    columnWidthsKey(definition.slug, activeView),
  );
  const displayLabelsByIdentity = useMemo(() => {
    const result = new Map<string, string>();
    for (const [field, label] of Object.entries(view?.labels ?? {})) {
      const identity = presentationFieldIdentity(field);
      if (identity !== undefined) result.set(identity, label);
    }
    return result;
  }, [view?.labels]);
  const displayLabelForColumn = (column: string): string => {
    const identity = presentationFieldIdentity(column);
    return identity === undefined
      ? column
      : (displayLabelsByIdentity.get(identity) ?? builtInFieldLabel(column));
  };
  const properties = useMemo(
    () =>
      new Map(
        effectiveProperties(definition.properties ?? []).map(
          ({ key, definition }) => [key, definition],
        ),
      ),
    [definition.properties],
  );
  const evaluationIdentity = useMemo(
    () =>
      JSON.stringify({
        revision: definition.revision,
        view: equivalentActiveView,
        columns: view?.columns ?? ["title"],
        hidden: hiddenColumns,
        grouping: view?.group_by ?? null,
        groupOverride: overrides.group ?? null,
        aggregates: view?.aggregates ?? [],
        sort: sort === undefined ? "inherited" : sort,
        outputShape: output?.shape ?? null,
      }),
    [
      definition.revision,
      equivalentActiveView,
      hiddenColumns,
      output?.shape,
      overrides.group,
      sort,
      view?.aggregates,
      view?.columns,
      view?.group_by,
    ],
  );
  /** The column the rows are actually grouped by, override before saved view. */
  const effectiveGroup = overrides.group
    ? overrides.group.kind === "by"
      ? overrides.group.field
      : undefined
    : (view?.group_by ?? undefined);
  const groupCollapse = useGroupCollapse(
    groupCollapseKey(definition.slug, activeView, effectiveGroup ?? ""),
  );
  const groupPanelIdBase = useId();
  const groupableColumn = (column: string) => {
    const identity = presentationFieldIdentity(column);
    if (identity === "body") return false;
    return identity?.startsWith("system:")
      ? GROUPABLE_SYSTEM_FIELDS[identity.slice("system:".length)] === true
      : canGroup(properties.get(propertyKey(column))?.type);
  };
  const columnAllowsSorting = (column: string) => {
    const property = properties.get(propertyKey(column));
    return (
      !readOnly &&
      (SYSTEM_COLUMNS[column] !== undefined
        ? SYSTEM_COLUMNS[column]
        : property != null && canSort(property.type))
    );
  };
  /** One source for the header `⋯` menus and the view-bar pickers. */
  const pickerColumn = (column: string): PickerColumn => {
    const property = properties.get(propertyKey(column));
    const label = displayLabelForColumn(column);
    return {
      column,
      label,
      allowsSorting: columnAllowsSorting(column),
      groupable: groupableColumn(column),
      presets: headerFilterPresets(
        column,
        quickFilterType(column, property),
        property,
        label,
      ),
      optionOverflow: headerOptionOverflow(property),
    };
  };
  const [activeCell, setActiveCell] = useState<ActiveCell | null>(null);
  const activeViewIdentityRef = useRef(equivalentActiveView);
  // The view being committed. Title refs attach before this component's
  // layout effects run, so on a view switch `activeViewIdentityRef` still
  // names the old view when the new grid's title buttons arrive.
  const committingViewRef = useRef(equivalentActiveView);
  committingViewRef.current = equivalentActiveView;
  const nextForwardFocusToken = useRef(0);
  const pendingForwardFocus = useRef<ForwardFocusRequest | undefined>(
    undefined,
  );
  const [forwardFocusRequest, setForwardFocusRequest] = useState<
    ForwardFocusRequest | undefined
  >(undefined);
  const editableColumns = visibleColumns.filter(
    (column) =>
      SYSTEM_COLUMNS[column] === undefined &&
      properties.has(propertyKey(column)),
  );
  const adjacentEditableColumn = (
    column: string,
    step: 1 | -1,
  ): string | undefined => {
    const index = editableColumns.indexOf(column);
    return index < 0 ? undefined : editableColumns[index + step];
  };
  const activeRowId = activeCell?.rowId;
  const activeCellIsRendered =
    activeCell !== null &&
    asciiCaseFold(activeCell.view) === equivalentActiveView &&
    !readOnly &&
    !memberDraftOpen &&
    !viewError &&
    !viewLoading &&
    editableColumns.includes(activeCell.column) &&
    (output?.shape === "flat"
      ? output.rows.some((row) => String(row.id) === activeRowId)
      : output?.shape === "grouped" &&
        output.groups.some(
          (group) =>
            !groupCollapse.collapsed.has(groupIdentity(group.key)) &&
            group.rows.some((row) => String(row.id) === activeRowId),
        ));

  useEffect(() => {
    if (activeCell && !activeCellIsRendered) {
      setActiveCell(null);
    }
  }, [activeCell, activeCellIsRendered]);
  const memberBlockerId = useId();
  const createdTitleRef = useRef<HTMLButtonElement | null>(null);
  const focusedCreatedId = useRef<string | undefined>(undefined);
  const createdFocusTimer = useRef<number | undefined>(undefined);
  const createdFocusRequest = useRef<CreatedFocusRequest | undefined>(
    focusCreatedId
      ? { id: focusCreatedId, view: equivalentActiveView }
      : undefined,
  );
  const createdFocusBlocked = useRef(Boolean(viewError || viewLoading));
  const createdRowFocusedHandler = useRef(onCreatedRowFocused);
  const viewRootRef = useRef<HTMLDivElement | null>(null);
  const activeViewControlRef = useRef<HTMLButtonElement | null>(null);

  const focusEntry = useCallback(() => {
    const target =
      activeViewControlRef.current ??
      viewRootRef.current?.querySelector<HTMLElement>('[role="grid"], table');
    if (
      !target?.isConnected ||
      (target instanceof HTMLButtonElement &&
        (target.disabled || target.getAttribute("aria-disabled") === "true"))
    ) {
      return false;
    }
    if (!(target instanceof HTMLButtonElement)) {
      target.tabIndex = -1;
    }
    target.focus();
    return (
      document.activeElement === target ||
      target.contains(document.activeElement)
    );
  }, []);

  // The title buttons carry the row id rather than a ref, so registering them
  // cannot disturb the created/forward focus refs already on that element.
  const focusRow = useCallback((rowId: string) => {
    const button = viewRootRef.current?.querySelector<HTMLButtonElement>(
      `[data-row-title="${CSS.escape(rowId)}"]`,
    );
    if (!button?.isConnected) return false;
    button.focus();
    return document.activeElement === button;
  }, []);

  useImperativeHandle(ref, () => ({ focusEntry, focusRow }), [
    focusEntry,
    focusRow,
  ]);

  useLayoutEffect(() => {
    const focusIsBlocked = Boolean(viewError || viewLoading);
    createdFocusBlocked.current = focusIsBlocked;
    createdRowFocusedHandler.current = onCreatedRowFocused;
    if (focusIsBlocked && createdFocusTimer.current !== undefined) {
      window.clearTimeout(createdFocusTimer.current);
      createdFocusTimer.current = undefined;
    }
    const request = createdFocusRequest.current;
    if (!focusCreatedId) {
      createdFocusRequest.current = undefined;
      focusedCreatedId.current = undefined;
    } else if (!request || request.id !== focusCreatedId) {
      createdFocusRequest.current = {
        id: focusCreatedId,
        view: equivalentActiveView,
      };
    }
  }, [
    equivalentActiveView,
    focusCreatedId,
    onCreatedRowFocused,
    viewError,
    viewLoading,
  ]);

  const setCreatedTitleRef = useCallback((node: HTMLButtonElement | null) => {
    createdTitleRef.current = node;
    if (!node) {
      if (createdFocusTimer.current !== undefined) {
        window.clearTimeout(createdFocusTimer.current);
        createdFocusTimer.current = undefined;
      }
      return;
    }
    const request = createdFocusRequest.current;
    if (
      !request ||
      request.view !== committingViewRef.current ||
      createdFocusBlocked.current ||
      focusedCreatedId.current === request.id ||
      createdFocusTimer.current !== undefined
    ) {
      return;
    }

    // Focus now, then again once the row's own effects have settled, in case
    // something in between (a row focused on entry) took it.
    node.focus();
    const { id: createdId, view: requestView } = request;
    createdFocusTimer.current = window.setTimeout(() => {
      createdFocusTimer.current = undefined;
      const current = createdFocusRequest.current;
      if (
        createdFocusBlocked.current ||
        createdTitleRef.current !== node ||
        current?.id !== createdId ||
        current.view !== requestView ||
        activeViewIdentityRef.current !== requestView ||
        !node.isConnected
      ) {
        return;
      }
      node.focus();
      queueMicrotask(() => {
        const latest = createdFocusRequest.current;
        if (
          !createdFocusBlocked.current &&
          createdTitleRef.current === node &&
          latest?.id === createdId &&
          latest.view === requestView &&
          activeViewIdentityRef.current === requestView &&
          node.isConnected &&
          document.activeElement === node
        ) {
          focusedCreatedId.current = createdId;
          createdRowFocusedHandler.current?.(createdId);
        }
      });
    }, 0);
  }, []);
  const setForwardTitleRef = useCallback(
    (token: number, node: HTMLButtonElement | null) => {
      const request = pendingForwardFocus.current;
      if (!request || request.token !== token) return;
      if (!node) {
        request.node = null;
        return;
      }
      request.node = node;
      const { rowId, view: requestView } = request;
      queueMicrotask(() => {
        const current = pendingForwardFocus.current;
        if (
          !current ||
          current.token !== token ||
          current.rowId !== rowId ||
          current.view !== requestView ||
          current.node !== node ||
          activeViewIdentityRef.current !== requestView ||
          !node.isConnected
        ) {
          return;
        }
        pendingForwardFocus.current = undefined;
        setForwardFocusRequest((requestState) =>
          requestState?.token === token ? undefined : requestState,
        );
        node.focus();
      });
    },
    [],
  );
  useLayoutEffect(() => {
    activeViewIdentityRef.current = equivalentActiveView;
    const request = pendingForwardFocus.current;
    if (!request || request.token !== forwardFocusRequest?.token) return;

    const requestRowIsRendered =
      output?.shape === "flat"
        ? output.rows.some((row) => String(row.id) === request.rowId)
        : output?.shape === "grouped" &&
          output.groups.some((group) =>
            group.rows.some((row) => String(row.id) === request.rowId),
          );
    const titleCanRender =
      visibleColumns.includes("title") &&
      !readOnly &&
      !memberDraftOpen &&
      !viewError &&
      !viewLoading;
    const createdTitleIsRendered =
      titleCanRender &&
      focusCreatedId !== undefined &&
      (output?.shape === "flat"
        ? output.rows.some((row) => String(row.id) === focusCreatedId)
        : output?.shape === "grouped" &&
          output.groups.some((group) =>
            group.rows.some((row) => String(row.id) === focusCreatedId),
          ));

    const fallbackNode = createdTitleIsRendered
      ? createdTitleRef.current
      : request.view === equivalentActiveView &&
          requestRowIsRendered &&
          titleCanRender
        ? undefined
        : viewRootRef.current;
    if (fallbackNode === undefined) return;

    pendingForwardFocus.current = undefined;
    setForwardFocusRequest((current) =>
      current?.token === request.token ? undefined : current,
    );
    if (!fallbackNode) return;
    const committedView = equivalentActiveView;
    queueMicrotask(() => {
      if (
        nextForwardFocusToken.current === request.token &&
        activeViewIdentityRef.current === committedView &&
        fallbackNode.isConnected
      ) {
        fallbackNode.focus();
      }
    });
  }, [
    equivalentActiveView,
    forwardFocusRequest,
    focusCreatedId,
    memberDraftOpen,
    output,
    readOnly,
    viewError,
    viewLoading,
    visibleColumns,
  ]);
  const memberBlocker =
    memberCapability?.enabled === true
      ? undefined
      : (memberCapability?.blockers?.[0]?.message ??
        "Member creation is unavailable for this view.");
  const memberAddDisabled =
    memberDraftOpen || memberSaving || memberCapability?.enabled !== true;

  const createdTitleCanReceiveFocus =
    focusCreatedId !== undefined &&
    !viewError &&
    !viewLoading &&
    (output?.shape === "flat"
      ? output.rows.some((row) => String(row.id) === focusCreatedId)
      : output?.shape === "grouped" &&
        output.groups.some((group) =>
          group.rows.some((row) => String(row.id) === focusCreatedId),
        ));
  useEffect(() => {
    if (createdTitleCanReceiveFocus) {
      setCreatedTitleRef(createdTitleRef.current);
    }
  }, [createdTitleCanReceiveFocus, setCreatedTitleRef]);

  useEffect(
    () => () => {
      if (createdFocusTimer.current !== undefined) {
        window.clearTimeout(createdFocusTimer.current);
      }
    },
    [],
  );

  const [contextTarget, setContextTarget] = useState<RowContextTarget | null>(
    null,
  );
  /** The cell section the row's menu shows, when a cell summoned it. */
  const contextCell = (row: QueryRow): RowMenuCell | undefined => {
    const column = contextTarget?.column;
    if (contextTarget?.rowId !== String(row.id) || column === undefined)
      return undefined;
    return {
      column,
      label: displayLabelForColumn(column),
      type: quickFilterType(column, properties.get(propertyKey(column))),
      value: (row.columns as Record<string, CellValue>)[column],
    };
  };
  const [archiveTarget, setArchiveTarget] = useState<QueryRow | null>(null);
  const [archiveFocus, setArchiveFocus] = useState<
    ArchiveFocusRequest | undefined
  >(undefined);
  const rowsInOrder = useMemo<QueryRow[]>(() => {
    if (output?.shape === "flat") return output.rows;
    if (output?.shape === "grouped")
      return output.groups.flatMap((group) => group.rows);
    return [];
  }, [output]);
  const selectionKey = model.query.identity ?? evaluationIdentity;
  const [storedSelection, setStoredSelection] = useState<{
    key: string;
    version: number;
    ids: RowSelectionState;
    anchor?: string;
  }>({ key: selectionKey, version: 0, ids: {} });
  if (storedSelection.key !== selectionKey) {
    setStoredSelection({
      key: selectionKey,
      version: storedSelection.version + 1,
      ids: {},
    });
  }
  const selectionVersion = useRef(storedSelection.version);
  selectionVersion.current = storedSelection.version;
  const [bulkPending, setBulkPending] = useState(false);
  const selectedIds =
    storedSelection.key === selectionKey ? storedSelection.ids : {};
  const selectedRows = rowsInOrder.filter((row) => selectedIds[row.id]);
  const setSelection = (ids: RowSelectionState) =>
    setStoredSelection((current) =>
      current.key === selectionKey &&
      current.version === storedSelection.version
        ? { key: selectionKey, version: current.version, ids }
        : current,
    );
  const toggleSelection = (row: QueryRow, range: boolean) => {
    const ids = { ...selectedIds };
    const index = rowsInOrder.findIndex((candidate) => candidate.id === row.id);
    const anchor =
      storedSelection.key === selectionKey ? storedSelection.anchor : undefined;
    const anchorIndex = rowsInOrder.findIndex(
      (candidate) => candidate.id === anchor,
    );
    if (range && anchorIndex >= 0) {
      for (const candidate of rowsInOrder.slice(
        Math.min(index, anchorIndex),
        Math.max(index, anchorIndex) + 1,
      ))
        ids[candidate.id] = true;
    } else if (ids[row.id]) delete ids[row.id];
    else ids[row.id] = true;
    setStoredSelection({
      version: storedSelection.version,
      key: selectionKey,
      ids,
      anchor: range && anchor ? anchor : row.id,
    });
  };
  /** Multi-select editors suggest the values each column already holds. */
  const columnSuggestions = useMemo(() => {
    const result = new Map<string, string[]>();
    for (const [key, property] of properties) {
      if (property.type !== "multi_select") continue;
      const values = new Set<string>();
      for (const loaded of rowsInOrder) {
        const cell = (loaded.columns as Record<string, CellValue>)[key];
        for (const item of Array.isArray(cell) ? cell : [cell]) {
          if (typeof item === "string" && item !== "") values.add(item);
        }
      }
      result.set(key, [...values]);
    }
    return result;
  }, [properties, rowsInOrder]);
  // Opening the page is what the title button already does, so a menu holding
  // only that is a button with nothing behind it: the read-only definition
  // preview wires no row actions at all.
  const hasRowActions =
    onOpenPageInNewTab !== undefined ||
    onCopyWikilink !== undefined ||
    onDuplicateRow !== undefined ||
    onSaveTemplate !== undefined ||
    onArchiveRow !== undefined;
  const rowActions = useMemo<RowMenuActions>(
    () => ({
      onOpenPage,
      onOpenPageInNewTab,
      onCopyWikilink,
      onDuplicateRow,
      onSaveTemplate: onSaveTemplate
        ? (row: QueryRow) => setTemplateTarget(row)
        : undefined,
      // Without a handler there is no dialog to open, so the item stays inert.
      onArchiveRow: onArchiveRow
        ? (row: QueryRow) => setArchiveTarget(row)
        : undefined,
    }),
    [
      onArchiveRow,
      onCopyWikilink,
      onDuplicateRow,
      onSaveTemplate,
      onOpenPage,
      onOpenPageInNewTab,
    ],
  );

  // The archived row leaves the output only once the refetch lands; until then
  // its successor's title button is not there to take focus.
  useEffect(() => {
    if (!archiveFocus) return;
    if (rowsInOrder.some((row) => String(row.id) === archiveFocus.removedRowId))
      return;
    const { nextRowId } = archiveFocus;
    setArchiveFocus(undefined);
    if (nextRowId === undefined || !focusRow(nextRowId)) focusEntry();
  }, [archiveFocus, focusEntry, focusRow, rowsInOrder]);

  const primarySort = sort?.[0];
  const sortDescriptor = primarySort
    ? {
        column: primarySort.field,
        direction:
          primarySort.dir === "desc"
            ? ("descending" as const)
            : ("ascending" as const),
      }
    : undefined;

  /**
   * Tab (`step` 1) and Shift+Tab (`step` -1) from an inline editor: commit,
   * then open the adjacent editable column in the same row. Past the last
   * column, focus the next row's title; before the first, this row's title.
   */
  const commitAndMove = (
    rows: QueryRow[],
    row: QueryRow,
    column: string,
    value: CellValue,
    hint: PropertyType | undefined,
    step: 1 | -1,
  ) => {
    const token = nextForwardFocusToken.current + 1;
    nextForwardFocusToken.current = token;
    pendingForwardFocus.current = undefined;
    setForwardFocusRequest(undefined);
    onCommitCell(row, column, value, hint);
    const adjacentColumn = adjacentEditableColumn(column, step);
    if (adjacentColumn) {
      setActiveCell({
        rowId: String(row.id),
        column: adjacentColumn,
        view: activeView,
      });
      return;
    }
    const rowIndex = rows.findIndex(
      (candidate) => String(candidate.id) === String(row.id),
    );
    const targetRowId = String(
      (step === 1 ? rows[rowIndex + 1]?.id : undefined) ?? row.id,
    );
    const request: ForwardFocusRequest = {
      token,
      view: equivalentActiveView,
      rowId: targetRowId,
      node: null,
      ref: (node) => setForwardTitleRef(token, node),
    };
    pendingForwardFocus.current = request;
    setForwardFocusRequest(request);
    setActiveCell(null);
  };

  /** Title first, pinned and filling; `columns` keeps hidden ones too, so a
   * move reported by the grid is already the whole order. */
  const columnVisibility = useMemo(
    () => Object.fromEntries(hiddenColumns.map((column) => [column, false])),
    [hiddenColumns],
  );
  const firstVisibleColumn = visibleColumns[0];

  const headerFor = (column: string, sorted: SortDirection | undefined) => {
    const capability = pickerColumn(column);
    const label = capability.label;
    const heading = (
      <span
        title={properties.get(propertyKey(column))?.description ?? undefined}
        className="inline-flex items-center gap-1"
      >
        {label}
        {sorted && (
          <span aria-hidden="true">{sorted === "ascending" ? "↑" : "↓"}</span>
        )}
      </span>
    );
    if (readOnly) return heading;
    return (
      <BaseHeaderMenu
        column={column}
        description={
          properties.get(propertyKey(column))?.description ?? undefined
        }
        label={label}
        allowsSorting={capability.allowsSorting}
        groupable={capability.groupable}
        groupedByThis={effectiveGroup === column}
        visibleCount={visibleColumns.length}
        canMoveLeft={
          onReorderColumns !== undefined &&
          movedColumnOrder(columns, hiddenColumns, column, -1) !== undefined
        }
        canMoveRight={
          onReorderColumns !== undefined &&
          movedColumnOrder(columns, hiddenColumns, column, 1) !== undefined
        }
        onMove={(delta) => {
          const next = movedColumnOrder(columns, hiddenColumns, column, delta);
          if (next) onReorderColumns?.(next);
        }}
        resizable={column !== "title"}
        presets={capability.presets}
        optionOverflow={capability.optionOverflow}
        onSortChange={onSortChange}
        onAddQuickFilter={onAddQuickFilter ?? noop}
        onSetGroup={onSetGroup ?? noop}
        onHideColumn={onHideColumn ?? noop}
      >
        {heading}
      </BaseHeaderMenu>
    );
  };

  const cellFor = (rows: QueryRow[], row: QueryRow, column: string) => {
    const property = properties.get(propertyKey(column));
    const color =
      column === firstVisibleColumn ? rowColor(row.color) : undefined;
    return (
      // One menu serves the row; each cell forwards its context events to
      // the `⋯` button that owns it.
      <div className="flex min-w-0 items-center">
        {color ? (
          <span
            role="img"
            aria-label={`${color.label} row colour`}
            title={`${color.label} row colour`}
            className="pointer-events-none absolute inset-y-2 left-0 w-[3px] rounded-full"
            style={{ backgroundColor: color.token }}
          />
        ) : null}
        <CellContextTrigger
          row={row}
          column={column}
          onContextTarget={setContextTarget}
        >
          <BaseTableCell
            row={row}
            column={column}
            property={property}
            readOnly={readOnly}
            draftOpen={memberDraftOpen}
            titleRef={
              row.id === focusCreatedId
                ? setCreatedTitleRef
                : forwardFocusRequest?.view === equivalentActiveView &&
                    String(row.id) === forwardFocusRequest.rowId
                  ? forwardFocusRequest.ref
                  : undefined
            }
            onOpenPage={onOpenPage}
            suggestions={columnSuggestions.get(propertyKey(column))}
            editing={
              activeCell?.rowId === String(row.id) &&
              activeCell.column === column &&
              asciiCaseFold(activeCell.view) === equivalentActiveView
            }
            onEdit={() => {
              pendingForwardFocus.current = undefined;
              nextForwardFocusToken.current += 1;
              setForwardFocusRequest(undefined);
              setActiveCell({
                rowId: String(row.id),
                column,
                view: activeView,
              });
            }}
            onCancel={() => {
              if (pendingForwardFocus.current) return;
              setForwardFocusRequest(undefined);
              setActiveCell(null);
            }}
            onCommit={(value, hint) => {
              pendingForwardFocus.current = undefined;
              nextForwardFocusToken.current += 1;
              setForwardFocusRequest(undefined);
              setActiveCell(null);
              onCommitCell(row, column, value, hint);
            }}
            onMove={(value, hint, step) =>
              commitAndMove(rows, row, column, value, hint, step)
            }
          />
        </CellContextTrigger>
        {column === firstVisibleColumn && hasRowActions ? (
          <RowActionsButton
            row={row}
            readOnly={readOnly}
            actions={rowActions}
            cell={contextCell(row)}
            restoreFocus={
              contextTarget?.rowId === String(row.id)
                ? contextTarget.origin
                : null
            }
            onContextTarget={setContextTarget}
            onAddQuickFilter={onAddQuickFilter}
            onCopyValue={onCopyValue}
          />
        ) : null}
      </div>
    );
  };

  const dataColumns = (rows: QueryRow[]): DataColumn<QueryRow>[] =>
    columns.map((column) => {
      const title = column === "title";
      return {
        id: column,
        label: displayLabelForColumn(column),
        header: ({ sorted }) => headerFor(column, sorted),
        cell: (row) => cellFor(rows, row, column),
        width: title ? undefined : defaultColumnWidth(column),
        minWidth: title ? TITLE_MIN_WIDTH : undefined,
        fill: title,
        pinned: title,
        resizable: !title,
        sortable: columnAllowsSorting(column),
        rowHeader: column === firstVisibleColumn,
        cellClassName:
          "relative align-middle first:rounded-l-[10px] last:rounded-r-[10px]",
      };
    });

  const onHeaderSort = (column: string) =>
    onSortChange([
      {
        field: column,
        dir:
          sortDescriptor?.column === column &&
          sortDescriptor.direction === "ascending"
            ? "desc"
            : "asc",
      },
    ]);

  const grid = (rows: QueryRow[], label: string, cacheIdentity: string) => {
    const table = (
      <DataTable
        // Sort, hide, group and revision remount the grid; an order or width
        // change does not, so focus stays on a moved header. Opening the draft
        // swaps every title button for a span, and starts the rows afresh.
        key={`${cacheIdentity}:${memberDraftOpen ? "draft" : "active"}`}
        ariaLabel={label}
        rows={rows}
        columns={dataColumns(rows)}
        getRowId={(row) => String(row.id)}
        density={dense ? "compact" : "comfortable"}
        selection={
          !readOnly && !memberDraftOpen && model.bulk
            ? {
                selected: selectedIds,
                disabled: bulkPending,
                onChange: setSelection,
                onToggle: toggleSelection,
                onSelectAll: (selected) => {
                  const next = { ...selectedIds };
                  for (const row of rows) {
                    if (selected) next[row.id] = true;
                    else delete next[row.id];
                  }
                  setSelection(next);
                },
                allLabel:
                  output?.shape === "grouped"
                    ? `Select all loaded rows in ${label}`
                    : "Select all loaded rows",
                rowLabel: (row) => `Select ${row.title ?? row.path}`,
              }
            : undefined
        }
        sort={readOnly ? undefined : sortDescriptor}
        onHeaderSort={readOnly ? undefined : onHeaderSort}
        columnOrder={columns}
        onColumnOrderChange={
          readOnly || !onReorderColumns
            ? undefined
            : (next) => onReorderColumns(next)
        }
        columnVisibility={columnVisibility}
        columnWidths={columnWidths.widths}
        onColumnWidthChange={readOnly ? undefined : columnWidths.setWidth}
        rowClassName={(_row, state) =>
          cn(
            state.selected ? "*:bg-accent-tint" : "hover:*:bg-sink",
            dense ? "h-8" : "h-[42px]",
          )
        }
        // The scroller moves the rows under the header, not past it.
        stickyHeader={compact}
        className={
          dense
            ? "text-[12.5px] [--title:13.5px]"
            : "text-[13px] [--title:14.5px]"
        }
      />
    );
    if (compact) return table;
    // Fixed widths can outgrow the page; the table scrolls sideways on its
    // own. Only sideways: a vertical scroller would become the page that
    // PageUp/PageDown measure.
    return <div className="overflow-x-auto overflow-y-hidden">{table}</div>;
  };

  const boardField =
    effectiveGroup &&
    presentationFieldIdentity(effectiveGroup)?.startsWith("property:")
      ? properties.get(propertyKey(effectiveGroup))
      : undefined;
  const groups = useMemo<GroupResult[] | null>(() => {
    if (output?.shape !== "grouped") return null;
    return board
      ? boardGroups(
          output.groups,
          boardField ? orderedOptions(boardField) : [],
          view?.aggregates ?? [],
        )
      : output.groups;
  }, [output, board, boardField, view?.aggregates]);
  // A row that is about to take focus must be on screen, so its group is
  // rendered open and the stored fold is dropped.
  const forcedOpenRowIds = [focusCreatedId, archiveFocus?.nextRowId].filter(
    (id): id is string => id !== undefined,
  );
  const forcedOpenGroup =
    forcedOpenRowIds.length === 0
      ? undefined
      : groups?.find((group) =>
          group.rows.some((row) => forcedOpenRowIds.includes(String(row.id))),
        );
  const forcedOpenIdentity =
    forcedOpenGroup === undefined
      ? undefined
      : groupIdentity(forcedOpenGroup.key);
  const collapsedGroups = groupCollapse.collapsed;
  const isGroupExpanded = (identity: string) =>
    readOnly ||
    identity === forcedOpenIdentity ||
    !collapsedGroups.has(identity);
  const groupIdentities = (groups ?? []).map((group) =>
    groupIdentity(group.key),
  );
  const anyGroupExpanded = groupIdentities.some(isGroupExpanded);
  const anyGroupCollapsed = groupIdentities.some(
    (identity) => !isGroupExpanded(identity),
  );
  const expandGroup = groupCollapse.expand;
  useEffect(() => {
    if (
      forcedOpenIdentity !== undefined &&
      collapsedGroups.has(forcedOpenIdentity)
    ) {
      expandGroup(forcedOpenIdentity);
    }
  }, [collapsedGroups, expandGroup, forcedOpenIdentity]);
  const capStatus = (() => {
    // A compact view scrolls, so it reports how far it has read rather than
    // what a limit excluded.
    if (compact && rowWindow && output?.shape === "flat") {
      const { loaded, total, hasMore, cappedBy } = rowWindow;
      if (total === undefined || loaded >= total) return undefined;
      const seen = `Showing ${loaded} of ${total} rows`;
      if (rowWindow.isLoadingMore) return `${seen}; loading more…`;
      if (cappedBy === "author") {
        return `${seen}; this embed's limit stops here.`;
      }
      if (cappedBy === "ceiling") {
        return `${seen}; narrow the embed's filter to reach the rest.`;
      }
      return hasMore ? `${seen}; scroll for more.` : `${seen}.`;
    }
    if (output?.shape === "flat" && output.rows.length < output.total) {
      const excluded = output.total - output.rows.length;
      return `Showing ${output.rows.length} of ${output.total} rows; ${excluded} rows excluded by the current limit.`;
    }
    if (output?.shape === "grouped") {
      let shown = 0;
      let total = 0;
      for (const group of output.groups) {
        shown += group.rows.length;
        total += group.total;
      }
      if (shown < total) {
        return `Showing ${shown} of ${total} rows across groups; ${total - shown} rows excluded by the current per-group limit.`;
      }
    }
    return undefined;
  })();
  const shouldRenderGrid = output !== undefined || (!viewError && !viewLoading);
  // An embed that renders a header over nothing looks broken; say it is empty.
  const emptyResult =
    !viewLoading &&
    !viewError &&
    (output?.shape === "flat"
      ? output.rows.length === 0
      : output?.shape === "grouped" && output.groups.length === 0);
  const approachEnd = useCallback(() => {
    if (!rowWindow?.hasMore || rowWindow.isLoadingMore) return;
    rowWindow.loadMore();
  }, [rowWindow]);

  const rowCount =
    output?.shape === "flat"
      ? output.total
      : output?.shape === "grouped"
        ? output.groups.reduce((n, g) => n + g.total, 0)
        : undefined;
  const rowCountLabel =
    rowCount === undefined
      ? undefined
      : `${rowCount.toLocaleString("en-US")} ${rowCount === 1 ? "row" : "rows"}`;
  const viewTabClass = (active: boolean) =>
    cn(
      "relative flex items-center px-0.5 text-[13.5px]",
      screen ? "h-11" : "h-8",
      active
        ? "font-medium text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent"
        : "text-mute hover:text-ink",
    );
  const viewsNav = (
    <nav aria-label="Views" className="flex flex-wrap items-stretch gap-x-5">
      {(definition.views ?? []).map((v) =>
        readOnly ? (
          <span
            key={v.name}
            className={viewTabClass(
              asciiCaseFold(v.name) === equivalentActiveView,
            )}
          >
            {v.name}
          </span>
        ) : (
          <button
            ref={
              asciiCaseFold(v.name) === equivalentActiveView
                ? activeViewControlRef
                : undefined
            }
            key={v.name}
            type="button"
            className={cn(
              viewTabClass(asciiCaseFold(v.name) === equivalentActiveView),
              "cursor-pointer",
              FOCUS_RING_NATIVE,
            )}
            aria-current={
              asciiCaseFold(v.name) === equivalentActiveView
                ? "page"
                : undefined
            }
            onClick={() => onViewChange(v.name)}
          >
            {v.name}
          </button>
        ),
      )}
    </nav>
  );
  const collapseAll =
    !readOnly && groups && groups.length > 0 ? (
      <Button
        variant="ghost"
        size="sm"
        isDisabled={forcedOpenIdentity !== undefined}
        aria-description={
          forcedOpenIdentity !== undefined
            ? "A group is temporarily kept open to focus its row."
            : undefined
        }
        onPress={() =>
          anyGroupExpanded
            ? groupCollapse.collapseAll(groupIdentities)
            : groupCollapse.expandAll()
        }
      >
        {anyGroupExpanded ? "Collapse all" : "Expand all"}
      </Button>
    ) : null;
  const fieldsPopover =
    !readOnly && onHideColumn && onShowColumn ? (
      <FieldsPopover
        columns={columns}
        hidden={hiddenColumns}
        labelFor={displayLabelForColumn}
        onHideColumn={onHideColumn}
        onShowColumn={onShowColumn}
        onShowAll={onShowHiddenColumns ?? noop}
      />
    ) : null;
  const configureLink = !readOnly && configureSlug && (
    <Link
      to="/bases/$slug/edit"
      params={{ slug: configureSlug }}
      className={buttonStyles(
        "secondary",
        "sm",
        screen ? undefined : "ml-auto",
      )}
      aria-label={`Configure ${definition.name}`}
    >
      <Settings aria-hidden="true" className="h-3.5 w-3.5" />
      Configure
    </Link>
  );
  const addMemberButton = (variant: "primary" | "secondary") =>
    !readOnly ? (
      <>
        {/* Reset React Aria's press responder after an in-flight operation. */}
        <Button
          key={memberSaving ? "add-busy" : "add-ready"}
          variant={variant}
          size="sm"
          className={screen || configureSlug ? undefined : "ml-auto"}
          isDisabled={memberAddDisabled}
          aria-describedby={memberBlocker ? memberBlockerId : undefined}
          onPress={() => {
            setInitialTemplate(undefined);
            setInitialGroup(undefined);
            onAddMember?.();
          }}
        >
          Add member
        </Button>
        {(definition.templates?.length ?? 0) > 0 ? (
          <MenuTrigger>
            <Button
              variant="secondary"
              size="sm"
              isDisabled={memberAddDisabled}
              aria-label="New from template"
            >
              New from template
            </Button>
            <Menu aria-label="Row templates">
              {(definition.templates ?? []).map((template) => (
                <MenuItem
                  key={template.name}
                  id={template.name}
                  onAction={() => {
                    setInitialTemplate(template.name);
                    setInitialGroup(undefined);
                    onAddMember?.();
                  }}
                >
                  {template.name}
                </MenuItem>
              ))}
            </Menu>
          </MenuTrigger>
        ) : null}
        {memberBlocker ? (
          <span id={memberBlockerId} className="sr-only">
            {memberBlocker}
          </span>
        ) : null}
      </>
    ) : null;
  const pickerColumns = columns.map(pickerColumn);
  const draftGroup = effectiveGroup
    ? memberDraftFields.find(
        (field) =>
          presentationFieldIdentity(field.key) ===
          presentationFieldIdentity(effectiveGroup),
      )
    : undefined;
  if (view?.layout != null && view.layout !== "table" && !board) {
    return (
      <section ref={viewRootRef} tabIndex={-1} className="grid gap-3">
        {viewsNav}
        <p
          role="status"
          className="rounded-xl bg-sink px-4 py-3 text-sm text-ink-2"
        >
          Newer client required to display the “{view.layout}” layout.
        </p>
        {toolbarActions}
      </section>
    );
  }

  return (
    <section
      ref={viewRootRef}
      aria-label={`${definition.name} ${board ? "board" : "table"} view`}
      tabIndex={-1}
      className="flex flex-col gap-3"
    >
      {screen ? (
        <>
          <header
            className={cn(
              "flex flex-wrap items-end gap-x-7 gap-y-4",
              dense ? "pt-7" : "pt-10",
            )}
          >
            <div className="flex flex-col gap-2">
              <span className="flex items-center gap-2.5">
                <Tick />
                <span className="font-serif text-[19px] italic text-mute">
                  Base
                </span>
              </span>
              <h1
                className={cn(
                  "font-serif leading-none tracking-[-0.015em] text-ink",
                  dense ? "text-[44px]" : "text-[52px]",
                )}
              >
                {definition.name}
              </h1>
            </div>
            {rowCountLabel ? (
              <span className="pb-1.5 text-[14px] text-mute">
                {rowCountLabel}
              </span>
            ) : null}
            <div className="flex-1" />
            {!board && (
              <Switch isSelected={compactRows} onChange={setCompactRows}>
                Compact
              </Switch>
            )}
            {configureLink}
            {addMemberButton("primary")}
            {toolbarActions}
          </header>
          <div className="flex min-h-11 flex-wrap items-stretch gap-x-6 gap-y-2">
            {viewsNav}
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              {!readOnly ? (
                <>
                  <FilterPicker
                    columns={pickerColumns}
                    activeCount={overrides.quickFilters.length}
                    onAddQuickFilter={onAddQuickFilter ?? noop}
                  />
                  <SortPicker
                    columns={pickerColumns}
                    sort={sort?.[0] ?? view?.sort?.[0]}
                    overridden={sort !== undefined}
                    onSortChange={onSortChange}
                  />
                  {!board && (
                    <GroupPicker
                      columns={pickerColumns}
                      group={effectiveGroup}
                      savedGroup={view?.group_by ?? undefined}
                      overridden={overrides.group !== undefined}
                      onSetGroup={onSetGroup ?? noop}
                    />
                  )}
                </>
              ) : null}
              {fieldsPopover}
              {collapseAll}
            </div>
          </div>
          <FooterControls>
            <span>{`bases/${definition.slug}.base.toml`}</span>
            {rowCountLabel ? (
              <>
                <span aria-hidden className="text-faint">
                  ·
                </span>
                <span>{rowCountLabel}</span>
              </>
            ) : null}
          </FooterControls>
        </>
      ) : (
        <div
          className={cn(
            "flex flex-wrap items-center",
            compact ? "gap-2 pb-1.5" : "gap-3 pb-2",
          )}
        >
          {compact ? (
            // An embed sits inside someone else's document: naming the Base is
            // still needed, claiming a heading level is not.
            <p className="truncate text-[13px] font-medium text-ink">
              {definition.name}
            </p>
          ) : (
            <h1 className="text-[15px] font-medium text-ink">
              {definition.name}
            </h1>
          )}
          {viewsNav}
          {collapseAll}
          {fieldsPopover}
          {configureLink}
          {addMemberButton("secondary")}
          {toolbarActions}
        </div>
      )}
      {!readOnly && onSearchChange ? (
        <div className="flex flex-wrap items-center gap-2">
          <search
            aria-label="Search Base rows"
            className="flex items-center gap-2"
          >
            <input
              type="search"
              aria-label="Search rows"
              placeholder="Search rows"
              value={search}
              className={cn(
                "min-w-32 rounded-full bg-sink px-3 py-1.5 text-sm",
                FOCUS_RING_NATIVE,
              )}
              onChange={(event) => onSearchChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  onSearchChange("");
                }
              }}
            />
            {search ? (
              <Button
                variant="ghost"
                size="sm"
                onPress={() => onSearchChange("")}
              >
                Clear search
              </Button>
            ) : null}
          </search>
          {searchApplied && rowCount !== undefined ? (
            <span
              role="status"
              aria-live="polite"
              className="text-sm text-mute"
            >
              {rowCount.toLocaleString()} of{" "}
              {(output?.unfiltered_total ?? rowCount).toLocaleString()} rows
            </span>
          ) : null}
          <BaseCsvActions
            slug={definition.slug}
            view={activeView}
            query={{
              filter: model.query.filter,
              sort: sort ?? view?.sort ?? undefined,
              q: searchApplied || undefined,
              search_columns: visibleColumns,
              columns: visibleColumns,
              group_by: effectiveGroup ?? "",
            }}
          />
        </div>
      ) : null}
      {!readOnly && model.bulk && selectedRows.length > 0 ? (
        <BaseBulkActions
          key={selectionKey}
          rows={selectedRows}
          properties={effectiveProperties(definition.properties ?? [])}
          bulk={model.bulk}
          onPendingChange={setBulkPending}
          onClear={() => {
            setSelection({});
            focusEntry();
          }}
          onComplete={(result) => {
            if (selectionVersion.current !== storedSelection.version) return;
            const remaining = { ...selectedIds };
            for (const id of result.succeeded) delete remaining[id];
            setSelection(remaining);
            if (result.failures.length === 0) window.setTimeout(focusEntry, 0);
          }}
        />
      ) : null}
      <ViewOverridesStrip
        sort={sort}
        overrides={overrides}
        labelFor={displayLabelForColumn}
        readOnly={readOnly}
        save={overridesSave}
        onSortChange={onSortChange}
        onRemoveQuickFilter={onRemoveQuickFilter ?? noop}
        onSetGroup={onSetGroup ?? noop}
        onShowHiddenColumns={onShowHiddenColumns ?? noop}
        onResetColumnOrder={onResetColumnOrder ?? noop}
        onClear={onClearOverrides ?? noop}
        onSave={onSaveOverrides ?? noop}
        onReload={onReloadDefinition ?? noop}
      />
      {memberDraftOpen && onSaveMember && onCancelMember ? (
        <BaseMemberDraft
          fields={memberDraftFields}
          titleTemplate={memberTitleTemplate}
          templates={definition.templates}
          initialTemplate={initialTemplate}
          initialGroup={initialGroup}
          projects={projects}
          isSaving={memberSaving}
          isSaveDisabled={memberCapability?.enabled !== true}
          diagnostics={memberDiagnostics}
          summaryError={memberError}
          onSave={onSaveMember}
          onCancel={onCancelMember}
          onChange={onMemberEdit}
        />
      ) : null}

      {memberNotice ? (
        <p
          role="status"
          className="rounded-xl bg-sink px-4 py-2.5 text-[13px] text-mute"
        >
          {memberNotice}
        </p>
      ) : null}

      {viewError ? (
        <p
          role="alert"
          className="rounded-xl bg-sink px-4 py-2.5 text-[13px] text-warn"
        >
          View failed: {viewError}
        </p>
      ) : null}
      {rowActionError ? (
        <p
          role="alert"
          className="rounded-xl bg-sink px-4 py-2.5 text-[13px] text-warn"
        >
          {rowActionError}
        </p>
      ) : null}
      {viewLoading ? (
        <p
          role="status"
          aria-label="View loading"
          className="px-1 py-2 text-[13px] text-mute"
        >
          Loading…
        </p>
      ) : null}
      {capStatus ? (
        <p
          role="status"
          aria-label={compact ? "Result window" : "Result limit"}
          className="rounded-xl bg-sink px-4 py-2.5 text-[13px] text-mute"
        >
          {capStatus}
        </p>
      ) : null}
      {output && view?.metrics?.length ? (
        <BaseMetrics
          definitions={view.metrics}
          values={output.metrics ?? []}
          properties={definition.properties}
        />
      ) : null}
      {emptyResult ? (
        <p
          role="status"
          aria-label="Empty view"
          className="rounded-xl bg-sink px-4 py-2.5 text-[13px] text-mute"
        >
          {searchApplied
            ? "No rows match your search."
            : "No pages match this view."}
        </p>
      ) : null}
      {shouldRenderGrid ? (
        <>
          <ScrollViewport
            enabled={compact}
            autofill={!anyGroupCollapsed}
            onApproachEnd={approachEnd}
          >
            {board ? (
              groups &&
              effectiveGroup && (
                <BaseBoard
                  key={`${definition.slug}:${activeView}:${effectiveGroup}`}
                  groups={groups}
                  field={effectiveGroup}
                  columns={visibleColumns}
                  labelFor={displayLabelForColumn}
                  renderCell={cellFor}
                  renderAggregates={(values) => (
                    <AggregateChips
                      values={values}
                      definition={definition}
                      viewName={activeView}
                      rows={displayAggregateRows}
                    />
                  )}
                  expanded={isGroupExpanded}
                  toggle={readOnly ? undefined : groupCollapse.toggle}
                  move={
                    !readOnly && boardField && onMoveCard
                      ? (row, from, to) =>
                          onMoveCard(
                            row,
                            effectiveGroup,
                            from,
                            to,
                            boardField.type,
                          )
                      : undefined
                  }
                  addGroup={
                    !readOnly && boardField && onAddGroup
                      ? (option) => onAddGroup(effectiveGroup, option)
                      : undefined
                  }
                  canAdd={(key) =>
                    !memberAddDisabled &&
                    (draftGroup?.implied?.kind === "fixed"
                      ? draftGroup.implied.value === key
                      : draftGroup?.implied?.kind !== "choice" ||
                        draftGroup.implied.values.includes(key))
                  }
                  addMember={
                    readOnly || !draftGroup || !onAddMember
                      ? undefined
                      : (value) => {
                          setInitialTemplate(undefined);
                          setInitialGroup({ key: draftGroup.key, value });
                          onAddMember();
                        }
                  }
                />
              )
            ) : groups ? (
              <div className="flex flex-col gap-1">
                {groups.map((group, index) => {
                  const key =
                    group.key_label ??
                    (group.key == null
                      ? "(empty)"
                      : formatCellValue(group.key as CellValue));
                  const cacheIdentity = `${evaluationIdentity}:group:${JSON.stringify(group.key)}`;
                  const identity = groupIdentity(group.key);
                  const expanded = isGroupExpanded(identity);
                  const panelId = `${groupPanelIdBase}-group-${index}`;
                  return (
                    <section key={cacheIdentity}>
                      <header
                        className={cn(
                          "flex flex-wrap items-center gap-3",
                          dense ? "pt-3 pb-1" : "pt-5 pb-1",
                        )}
                      >
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-expanded={expanded}
                          isDisabled={
                            readOnly || identity === forcedOpenIdentity
                          }
                          aria-controls={panelId}
                          onPress={() => groupCollapse.toggle(identity)}
                          className={cn(
                            "h-auto gap-2 px-1 py-0 font-serif font-normal italic text-ink",
                            dense ? "text-[18px]" : "text-[21px]",
                          )}
                        >
                          {expanded ? (
                            <ChevronDown
                              aria-hidden="true"
                              className="h-4 w-4 text-mute"
                            />
                          ) : (
                            <ChevronRight
                              aria-hidden="true"
                              className="h-4 w-4 text-mute"
                            />
                          )}
                          {key}
                        </Button>
                        {group.key_path ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Open ${key}`}
                            onPress={() => onOpenPage(group.key_path ?? "")}
                          >
                            Open {key}
                          </Button>
                        ) : null}
                        <span className="text-[12.5px] text-mute tabular-nums">
                          {group.rows.length < group.total
                            ? `${group.rows.length} of ${group.total} rows`
                            : `${group.total} row${group.total === 1 ? "" : "s"}`}
                        </span>
                        <AggregateChips
                          values={group.aggregates}
                          definition={definition}
                          viewName={activeView}
                          rows={displayAggregateRows}
                        />
                      </header>
                      <div id={panelId}>
                        {expanded
                          ? grid(
                              group.rows,
                              `${definition.name} — ${key}`,
                              cacheIdentity,
                            )
                          : null}
                      </div>
                    </section>
                  );
                })}
              </div>
            ) : (
              grid(
                output?.shape === "flat" ? output.rows : [],
                `${definition.name} — ${activeView}`,
                `${evaluationIdentity}:flat`,
              )
            )}
          </ScrollViewport>
          {output?.shape === "flat" && (view?.aggregates?.length ?? 0) > 0 ? (
            // biome-ignore lint/a11y/useSemanticElements: this is a footer-style totals summary, not a form — a <fieldset> would misrepresent it as a form-control group, so <footer role="group"> keeps footer semantics while role="group" gives it a legitimately nameable ARIA role.
            <footer
              role="group"
              aria-labelledby={totalsLabelId}
              className="mt-2 flex flex-wrap items-center gap-2"
            >
              <span id={totalsLabelId} className="text-[12.5px] text-mute">
                Totals
              </span>
              <AggregateChips
                values={output.aggregates}
                definition={definition}
                viewName={activeView}
                rows={displayAggregateRows}
              />
            </footer>
          ) : null}
        </>
      ) : null}
      {shouldRenderGrid &&
      !board &&
      !readOnly &&
      !memberDraftOpen &&
      onAddMember ? (
        <Button
          variant="ghost"
          // The row reads as "+ Add member…"; its name stays plain for
          // assistive technology and matches the toolbar action.
          aria-label={`Add member to ${definition.name}`}
          className="w-full justify-start rounded-[10px] px-3 text-[13px] text-mute hover:text-ink"
          isDisabled={memberAddDisabled}
          aria-describedby={memberBlocker ? memberBlockerId : undefined}
          onPress={() => {
            setInitialTemplate(undefined);
            setInitialGroup(undefined);
            onAddMember?.();
          }}
        >
          + Add member…
        </Button>
      ) : null}
      {!readOnly && onArchiveRow ? (
        <ArchiveRowDialog
          row={archiveTarget}
          onCancel={() => setArchiveTarget(null)}
          onConfirm={async (target) => {
            const ids = rowsInOrder.map((candidate) => String(candidate.id));
            const index = ids.indexOf(String(target.id));
            const next = ids[index + 1] ?? ids[index - 1];
            await onArchiveRow(target);
            setArchiveFocus({
              removedRowId: String(target.id),
              nextRowId: next,
            });
            setArchiveTarget(null);
          }}
        />
      ) : null}
      {!readOnly && templateTarget && onSaveTemplate ? (
        <SaveRowTemplateDialog
          key={templateTarget.id}
          row={templateTarget}
          onSave={onSaveTemplate}
          onClose={() => setTemplateTarget(null)}
        />
      ) : null}
    </section>
  );
});
