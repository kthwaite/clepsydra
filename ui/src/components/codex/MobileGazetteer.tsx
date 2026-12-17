import { SlidersHorizontal } from "lucide-react";
import { useId, useState } from "react";
import {
  Button as AriaButton,
  Dialog,
  Heading,
  Modal,
  ModalOverlay,
} from "react-aria-components";
import type { ContentEntry } from "#/api/types";
import { ProjectOverviewLink } from "#/components/codex/ProjectOverviewLink";
import { TagManagementButton } from "#/components/codex/TagManagement";
import { FilterBar } from "#/components/filters/FilterBar";
import { KindIcon } from "#/components/KindIcon";
import { Button } from "#/components/ui/button";
import { Radio, RadioGroup } from "#/components/ui/radio-group";
import { cn } from "#/lib/cn";
import {
  activeFacets,
  type FilterField,
  type FilterState,
} from "#/lib/filters/model";
import { FOCUS_RING } from "#/lib/focusRing";
import { kindDisplayLabel, resolveKind } from "#/lib/kind";
import { formatDayMonthYear, formatRelativeTime } from "#/lib/time";
import { appendUniqueTag, type GazetteerSort } from "./gazetteer-filter";

export interface MobileGazetteerProps {
  filterState: FilterState;
  onFilterChange: (next: FilterState) => void;
  filterFields: readonly FilterField[];
  sort: GazetteerSort;
  rows: ContentEntry[];
  totalCount: number;
  filteredCount: number;
  page: number;
  pageCount: number;
  onSortChange: (sort: GazetteerSort) => void;
  onPageChange: (page: number) => void;
  onOpen: (path: string, title: string) => void;
}

const sortOptions: { value: GazetteerSort; label: string }[] = [
  { value: "ts", label: "Edited" },
  { value: "created", label: "Created" },
  { value: "title", label: "Title" },
  { value: "words", label: "Words" },
];

const fmt = (n: number) => n.toLocaleString("en-US");

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** Recent edits read relative ("3h ago"); anything older than a week gets
 *  a calendar day with a fixed month name ("15 Jan 2020"). */
function editedLabel(iso: string | null | undefined): string {
  const t = iso ? Date.parse(iso) : Number.NaN;
  if (iso && !Number.isNaN(t) && Date.now() - t >= WEEK_MS) {
    return formatDayMonthYear(iso);
  }
  return formatRelativeTime(iso);
}

export function MobileGazetteer({
  filterState,
  onFilterChange,
  filterFields,
  sort,
  rows,
  totalCount,
  filteredCount,
  page,
  pageCount,
  onSortChange,
  onPageChange,
  onOpen,
}: MobileGazetteerProps) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const sortHeadingId = useId();
  const selectedTags = [...(filterState.facets.tags ?? [])];
  const project = filterState.facets.project?.[0];

  const activeFilterCount =
    activeFacets(filterState).reduce(
      (sum, [, values]) => sum + values.length,
      0,
    ) + (filterState.text ? 1 : 0);

  const applyResultTag = (tag: string) => {
    const nextTags = appendUniqueTag(selectedTags, tag);
    if (nextTags !== selectedTags) {
      onFilterChange({
        ...filterState,
        facets: { ...filterState.facets, tags: nextTags },
      });
    }
  };

  return (
    <div className="flex min-h-full min-w-0 flex-col bg-ground pr-[max(16px,env(safe-area-inset-right))] pl-[max(16px,env(safe-area-inset-left))] text-ink">
      <header className="flex flex-wrap items-center justify-between gap-2 pt-5">
        <div className="min-w-0">
          <h1 className="text-[34px] font-black leading-[1.1] tracking-[-0.04em]">
            Gazetteer
          </h1>
          <span className="text-[13px] font-medium text-mute tabular-nums">
            Index · {fmt(filteredCount)} of {fmt(totalCount)}
          </span>
        </div>
        <AriaButton
          aria-haspopup="dialog"
          className={cn(
            "inline-flex min-h-11 cursor-pointer items-center gap-2 border border-keyline px-3 text-sm font-bold tabular-nums data-[hovered]:bg-hover data-[pressed]:bg-hover",
            FOCUS_RING,
          )}
          onPress={() => setFiltersOpen(true)}
        >
          <SlidersHorizontal aria-hidden className="h-[15px] w-[15px]" />
          Filters{activeFilterCount > 0 ? ` · ${activeFilterCount}` : ""}
        </AriaButton>
      </header>
      <div className="flex flex-wrap items-center gap-x-3 border-b border-keyline py-1 [&_a]:min-h-11 [&_button]:min-h-11">
        <TagManagementButton />
        {project && <ProjectOverviewLink project={project} />}
      </div>

      <div className="min-w-0 flex-1">
        {rows.length > 0 ? (
          <ul aria-label="Vault pages" className="divide-y divide-rule p-0">
            {rows.map((row) => {
              const title = row.title || row.path;
              const kind = resolveKind({ path: row.path, kind: row.kind });
              const wordCount = row.word_count;

              return (
                <li key={row.path} className="py-3">
                  <article className="flex min-w-0 flex-col gap-1">
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
                      <div className="flex min-w-0 flex-col gap-1">
                        <h2 className="text-[17px] font-bold leading-tight tracking-[-0.02em] wrap-anywhere">
                          {title}
                        </h2>
                        <p className="flex min-w-0 items-center gap-1.5 text-[13px] text-mute">
                          <KindIcon
                            kind={kind}
                            tone="mono"
                            size={13}
                            className="shrink-0"
                          />
                          <span className="shrink-0">
                            {kindDisplayLabel(kind)}
                          </span>
                          <span aria-hidden="true" className="text-faint">
                            ·
                          </span>
                          <span className="truncate">
                            {row.project || "No project"}
                          </span>
                        </p>
                        <p className="text-xs wrap-anywhere text-mute">
                          {row.path}
                        </p>
                      </div>
                      <Button
                        aria-label={`Open ${title}`}
                        className="min-h-11 px-3"
                        onPress={() => onOpen(row.path, title)}
                      >
                        Open
                      </Button>
                    </div>

                    <div className="flex min-w-0 flex-wrap gap-x-2 gap-y-1">
                      {row.tags.length > 0 ? (
                        row.tags.map((tag) => {
                          const isSelected = selectedTags.includes(tag);
                          return (
                            <AriaButton
                              key={tag}
                              aria-label={`Filter by tag ${tag}`}
                              aria-pressed={isSelected}
                              onPress={() => applyResultTag(tag)}
                              className={cn(
                                "min-h-11 max-w-full min-w-11 px-1 text-sm font-semibold wrap-anywhere",
                                FOCUS_RING,
                                isSelected
                                  ? "cursor-default bg-ink text-ground"
                                  : "cursor-pointer text-ink data-[hovered]:bg-hover data-[pressed]:bg-hover",
                              )}
                            >
                              #{tag}
                            </AriaButton>
                          );
                        })
                      ) : (
                        <span className="text-[13px] text-mute">No tags</span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-x-3 text-[13px] text-mute tabular-nums">
                      <span>
                        {wordCount == null
                          ? "Words unavailable"
                          : `${fmt(wordCount)} ${wordCount === 1 ? "word" : "words"}`}
                      </span>
                      <span>Edited {editedLabel(row.updated_at)}</span>
                    </div>
                  </article>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="py-6">
            <p className="text-[17px] font-bold text-ink">
              No pages match these filters.
            </p>
            <p className="mt-2 text-[13px] text-mute">
              Adjust the search or selected tags in Filters.
            </p>
          </div>
        )}
      </div>

      <nav
        aria-label="Gazetteer pagination"
        className="sticky bottom-0 flex items-center gap-2 border-t border-keyline bg-ground py-1"
      >
        <Button
          aria-label="Previous page"
          className="min-h-11 min-w-11 px-2"
          isDisabled={page <= 1}
          onPress={() => onPageChange(page - 1)}
        >
          Previous
        </Button>
        <span
          role="status"
          aria-live="polite"
          className="min-w-0 flex-1 text-center text-[13px] text-mute tabular-nums"
        >
          Page {page} of {pageCount} · {fmt(filteredCount)}{" "}
          {filteredCount === 1 ? "match" : "matches"}
        </span>
        <Button
          aria-label="Next page"
          className="min-h-11 min-w-11 px-2"
          isDisabled={page >= pageCount}
          onPress={() => onPageChange(page + 1)}
        >
          Next
        </Button>
      </nav>

      <ModalOverlay
        isOpen={filtersOpen}
        isDismissable
        onOpenChange={setFiltersOpen}
        className="fixed inset-0 z-50 flex h-[var(--visual-viewport-height,100dvh)] items-end bg-scrim"
      >
        <Modal className="max-h-[90%] w-full border-t border-keyline bg-raise pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] outline-none">
          <Dialog
            aria-label="Gazetteer filters"
            className="flex max-h-[calc(var(--visual-viewport-height,100dvh)*0.9)] min-h-0 flex-col outline-none [&_button]:min-h-11 [&_input:not([type=radio]):not([type=checkbox])]:min-h-11 [&_input]:text-base [&_[role=option]]:min-h-11"
          >
            <div className="flex shrink-0 items-center gap-3 border-b border-rule px-4 py-2">
              <Heading
                slot="title"
                className="min-w-0 flex-1 text-[23px] font-[850] leading-tight tracking-[-0.035em] text-ink"
              >
                Gazetteer filters
              </Heading>
              <Button
                aria-label="Close filters"
                className="min-h-11"
                onPress={() => setFiltersOpen(false)}
              >
                Close
              </Button>
            </div>

            <div className="flex min-h-0 flex-col gap-5 overflow-y-auto overscroll-contain px-4 pt-4 pb-[max(16px,env(safe-area-inset-bottom))]">
              <section className="flex shrink-0 flex-col gap-2">
                <h2 className="text-[17px] font-bold tracking-[-0.025em] text-ink">
                  Filter by
                </h2>
                <FilterBar
                  fields={filterFields}
                  primaryFieldIds={["kind", "project", "tags"]}
                  state={filterState}
                  onChange={onFilterChange}
                  textPlaceholder="Title, path, description, or tag"
                  textAriaLabel="Search pages"
                  className="flex-wrap [&_input]:w-full"
                  optionClassName="min-h-11"
                />
              </section>

              <section className="flex shrink-0 flex-col gap-2">
                <h2
                  id={sortHeadingId}
                  className="text-[17px] font-bold tracking-[-0.025em] text-ink"
                >
                  Sort pages
                </h2>
                <RadioGroup
                  segmented
                  aria-labelledby={sortHeadingId}
                  value={sort}
                  onChange={(value) => onSortChange(value as GazetteerSort)}
                  optionsClassName="grid w-full grid-cols-2 sm:grid-cols-4"
                >
                  {sortOptions.map((option) => (
                    <Radio
                      key={option.value}
                      value={option.value}
                      className="min-h-11 justify-center px-2 text-sm"
                    >
                      {option.label}
                    </Radio>
                  ))}
                </RadioGroup>
              </section>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </div>
  );
}
