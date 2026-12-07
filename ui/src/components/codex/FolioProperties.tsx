import { useId, useRef, useState } from "react";
import {
  type PageBasePropertiesResponse,
  type PageBaseProperty,
  type PagePropertyBlocker,
  type PropertyDefinition,
  type PropertyType,
  usePageBaseProperties,
  usePropertyCommit,
} from "#/api/bases";
import { formatApiError, isApiConflict, isApiError } from "#/api/error";
import { RatingDisplay } from "#/components/bases/cells/RatingCell";
import {
  type CellValue,
  formatCellValue,
} from "#/components/bases/cells/types";
import { EditableCell } from "#/components/bases/EditableCell";
import { STATUS_GROUP_LABELS } from "#/components/bases/property-options";
import { DEFAULT_RATING_MAX } from "#/components/bases/rating";
import { Tick } from "#/components/codex/Tick";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

interface FolioPropertiesProps {
  pageId: string;
  path: string;
  locked: boolean;
  readOnly: boolean;
}

interface FailedSave {
  key: string;
  value: CellValue;
  hint?: PropertyType;
  conflict: boolean;
  message: string;
}

function formatBaseNames(
  bases: PageBasePropertiesResponse["matching_bases"],
): string {
  const names = bases.map((base) => base.name);
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

function describeDefinition(definition: PropertyDefinition): string {
  const options =
    definition.options?.map((option) =>
      typeof option === "string"
        ? option
        : `${option.value} (${STATUS_GROUP_LABELS[option.group]})`,
    ) ?? [];
  const optionDetail = options.length > 0 ? ` [${options.join(", ")}]` : "";
  const relationDetail =
    definition.type === "relation" && definition.many != null
      ? definition.many
        ? " (many)"
        : " (one)"
      : "";
  const ratingDetail =
    definition.type === "rating"
      ? ` (1–${definition.max ?? DEFAULT_RATING_MAX} stars)`
      : "";
  return `${definition.type}${optionDetail}${relationDetail}${ratingDetail}${definition.description ? ` — ${definition.description}` : ""}`;
}

interface PropertyGroup {
  id: string;
  label: string;
  properties: PageBaseProperty[];
}

function groupProperties(
  projection: PageBasePropertiesResponse,
  properties: PageBaseProperty[],
): PropertyGroup[] {
  const bySlug = new Map<string, PropertyGroup>(
    projection.matching_bases.map((base) => [
      base.slug,
      { id: `base-${base.slug}`, label: base.name, properties: [] },
    ]),
  );
  const shared: PropertyGroup = {
    id: "shared",
    label: "Shared",
    properties: [],
  };

  for (const property of properties) {
    if (property.declarations.length > 1) {
      shared.properties.push(property);
      continue;
    }
    const declaration = property.declarations[0];
    if (declaration)
      bySlug.get(declaration.base.slug)?.properties.push(property);
  }

  const groups = projection.matching_bases
    .map((base) => bySlug.get(base.slug))
    .filter((group): group is PropertyGroup =>
      Boolean(group?.properties.length),
    );
  if (shared.properties.length > 0) groups.push(shared);
  return groups;
}

function isHiddenByDefault(property: PageBaseProperty): boolean {
  return (
    property.declarations.length > 0 &&
    property.declarations.every(
      ({ base }) => base.hide_member_properties === true,
    )
  );
}

function propertyTypeLabel(property: PageBaseProperty): string {
  if (property.definition) return property.definition.type;
  return Array.from(
    new Set(property.declarations.map(({ definition }) => definition.type)),
  ).join(" / ");
}

function blockerLabel(blocker: PagePropertyBlocker): string {
  switch (blocker) {
    case "schema_conflict":
      return "Schema conflict";
    case "reserved_key":
      return "Reserved property";
  }
}

function isPropertyRevisionConflict(error: unknown): boolean {
  if (isApiConflict(error)) return true;
  if (!isApiError(error)) return false;
  const detail = error.detail;
  return (
    typeof detail === "object" &&
    detail !== null &&
    "revision" in detail &&
    typeof detail.revision === "string"
  );
}

function propertyCellValue(property: PageBaseProperty): CellValue {
  if (!property.present) return null;
  return property.value as CellValue;
}

function sameCellValue(a: CellValue, b: CellValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function isEditableProperty(property: PageBaseProperty): boolean {
  return (
    property.compatibility === "compatible" &&
    property.patchable &&
    property.definition !== null
  );
}

function displayPropertyValue(property: PageBaseProperty) {
  if (property.blockers.includes("reserved_key")) return "Not exposed";
  if (!property.present) return "Not set";
  if (property.value === null) return "null";
  if (property.definition?.type === "rating")
    return (
      <RatingDisplay
        definition={property.definition}
        value={property.value as CellValue}
      />
    );
  const formatted = formatCellValue(property.value as CellValue);
  return formatted === "" ? "Empty value" : formatted;
}

const ACTION_CLASS = cn(
  "cursor-pointer rounded-full bg-sink px-3 py-1 text-[12.5px] text-ink-2 transition-colors hover:text-ink",
  FOCUS_RING_NATIVE,
);

/**
 * Backend-authoritative Base properties for one Folio. Editing delegates to the
 * same typed cells and revision-guarded PATCH path as Base tables.
 */
export function FolioProperties(props: FolioPropertiesProps) {
  return <PageFolioProperties key={props.pageId} {...props} />;
}

function PageFolioProperties({
  pageId,
  path,
  locked,
  readOnly,
}: FolioPropertiesProps) {
  const projection = usePageBaseProperties(pageId);
  const commit = usePropertyCommit();
  const id = useId();
  const [showHidden, setShowHidden] = useState(false);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [failedSave, setFailedSave] = useState<FailedSave | null>(null);
  const [focusReturnKey, setFocusReturnKey] = useState<string | null>(null);
  // Mirrors `editingKey` synchronously. Closing an editor unmounts its input,
  // and some browsers fire blur on that removal; the stale blur must not save
  // again after Enter or turn an Escape into a save.
  const openKeyRef = useRef<string | null>(null);

  if (!pageId) return null;

  const retryProjection = () => {
    void projection.refetch();
  };

  const openEditor = (key: string) => {
    openKeyRef.current = key;
    setEditingKey(key);
    setFocusReturnKey(null);
    setFailedSave(null);
  };

  const discardDraft = (key: string) => {
    openKeyRef.current = null;
    setFailedSave(null);
    setEditingKey(null);
    setFocusReturnKey(key);
  };

  const saveProperty = async (
    property: PageBaseProperty,
    value: CellValue,
    hint?: PropertyType,
    direction?: 1 | -1,
  ) => {
    const current = projection.data;
    if (!current || savingKey !== null) return;
    if (openKeyRef.current !== property.key) return;
    // Follow displayed group order, not the projection's interleaved key order.
    const ordered = groups.flatMap((group) => group.properties);
    const index = ordered.findIndex(({ key }) => key === property.key);
    const candidates =
      direction === 1
        ? ordered.slice(index + 1)
        : direction === -1
          ? ordered.slice(0, index).reverse()
          : [];
    const finish = (updated: PageBasePropertiesResponse) => {
      // Do not steal focus if the user left this editor while saving.
      if (openKeyRef.current !== property.key) return;
      const next = candidates.find((candidate) =>
        updated.properties.some(
          (field) =>
            field.key === candidate.key &&
            isEditableProperty(field) &&
            (showHidden || !isHiddenByDefault(field)),
        ),
      );
      if (next && !locked && !readOnly) openEditor(next.key);
      else discardDraft(property.key);
    };
    if (sameCellValue(value, propertyCellValue(property))) {
      finish(current);
      return;
    }

    setSavingKey(property.key);
    setFailedSave(null);
    try {
      await commit(
        { id: pageId, path },
        property.key,
        value,
        hint,
        current.revision,
      );
      const refreshed = await projection.refetch();
      finish(refreshed.data ?? current);
    } catch (error) {
      setFailedSave({
        key: property.key,
        value,
        hint,
        conflict: isPropertyRevisionConflict(error),
        message: formatApiError(
          error,
          `Could not update ${property.key}. The draft is still available.`,
        ),
      });
    } finally {
      setSavingKey(null);
    }
  };

  const errorMessage = projection.isError
    ? formatApiError(
        projection.error,
        "Property projection is temporarily unavailable.",
      )
    : null;
  const properties = projection.data?.properties ?? [];
  const hasHidden = properties.some(isHiddenByDefault);
  const visibleProperties = showHidden
    ? properties
    : properties.filter(
        (property) =>
          !isHiddenByDefault(property) ||
          property.key === editingKey ||
          property.key === savingKey ||
          property.key === failedSave?.key,
      );
  const groups = projection.data
    ? groupProperties(projection.data, visibleProperties)
    : [];
  const hideDisabled =
    editingKey !== null || savingKey !== null || failedSave !== null;

  if (!projection.isError && projection.data?.matching_bases.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={`${id}-heading`} className="mt-6">
      <div className="mb-3 flex items-center gap-2.5">
        <Tick />
        <h2
          id={`${id}-heading`}
          className="font-serif text-[18px] italic leading-none text-mute"
        >
          Base properties
        </h2>
        {projection.isFetching ? (
          <span className="text-[12.5px] text-mute">Refreshing…</span>
        ) : null}
        {hasHidden ? (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={showHidden}
            aria-controls={`${id}-properties`}
            isDisabled={showHidden && hideDisabled}
            onPress={() => setShowHidden((shown) => !shown)}
          >
            {showHidden ? "Hide hidden properties" : "Show hidden properties"}
          </Button>
        ) : null}
      </div>

      {errorMessage ? (
        <div className="mb-2 rounded-xl bg-[color-mix(in_oklab,var(--hot)_8%,transparent)] p-3">
          <p role="alert" className="m-0 text-[13px] text-hot">
            {errorMessage}
          </p>
          <button
            type="button"
            className={cn(ACTION_CLASS, "mt-2")}
            onClick={retryProjection}
          >
            Retry loading properties
          </button>
        </div>
      ) : null}

      {!projection.data && projection.isLoading ? (
        <p className="m-0 text-[13px] text-mute">Loading properties…</p>
      ) : null}

      {projection.data &&
      projection.data.matching_bases.length > 0 &&
      projection.data.properties.length === 0 ? (
        <div>
          <p className="m-0 text-[13.5px] font-medium text-ink-2">
            No declared properties
          </p>
          <p className="mt-1 mb-0 text-[13px] text-mute">
            {formatBaseNames(projection.data.matching_bases)} match
            {projection.data.matching_bases.length === 1 ? "es" : ""} this page.
          </p>
        </div>
      ) : null}

      <div id={`${id}-properties`} className="space-y-3">
        {groups.map((group) => {
          const groupHeadingId = `${id}-group-${group.id}`;

          return (
            <section key={group.id} aria-labelledby={groupHeadingId}>
              <h3
                id={groupHeadingId}
                className="mb-1.5 text-[12.5px] text-mute"
              >
                {group.label}
              </h3>
              <ul className="m-0 space-y-1 p-0">
                {group.properties.map((property, index) => {
                  const provenanceId = `${id}-provenance-${group.id}-${index}`;
                  const errorId = `${id}-error-${group.id}-${index}`;
                  const propertyFailure =
                    failedSave?.key === property.key ? failedSave : null;
                  const describedBy = propertyFailure
                    ? `${provenanceId} ${errorId}`
                    : provenanceId;
                  const canEdit =
                    !locked && !readOnly && isEditableProperty(property);
                  const readOnlyReason = locked
                    ? "Page is locked"
                    : readOnly
                      ? "Folio is read-only"
                      : null;
                  const blockers = property.blockers.map(blockerLabel);
                  if (!canEdit && !readOnlyReason && blockers.length === 0) {
                    blockers.push("Read-only property");
                  }

                  return (
                    <li
                      key={property.key}
                      className="grid list-none gap-x-4 gap-y-0.5 py-0.5 sm:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)]"
                    >
                      <div className="min-w-0">
                        <div className="flex min-w-0 items-baseline gap-2">
                          <h4
                            title={
                              property.declarations
                                .map(({ base, definition }) =>
                                  definition.description
                                    ? `${base.name}: ${definition.description}`
                                    : "",
                                )
                                .filter(Boolean)
                                .join("\n") || undefined
                            }
                            className="m-0 break-all text-[13.5px] font-medium text-ink-2"
                          >
                            {property.key}
                          </h4>
                          <span className="shrink-0 text-[12px] text-faint">
                            {propertyTypeLabel(property)}
                          </span>
                        </div>
                        {property.declarations
                          .filter(({ definition }) => definition.description)
                          .map(({ base, definition }) => (
                            <p
                              key={base.slug}
                              className="m-0 mt-1 text-[12px] text-mute"
                            >
                              {property.declarations.length > 1
                                ? `${base.name}: `
                                : ""}
                              {definition.description}
                            </p>
                          ))}
                        <div className="mt-1 flex flex-wrap gap-1">
                          {readOnlyReason ? (
                            <span className="text-[12px] text-mute">
                              {readOnlyReason}
                            </span>
                          ) : null}
                          {blockers.map((blocker) => (
                            <span
                              key={blocker}
                              className="text-[12px] text-hot"
                            >
                              {blocker}
                            </span>
                          ))}
                        </div>
                      </div>

                      <div className="min-w-0">
                        {canEdit && property.definition ? (
                          <EditableCell
                            value={propertyCellValue(property)}
                            definition={property.definition}
                            isEditing={editingKey === property.key}
                            focusOnDisplay={focusReturnKey === property.key}
                            preserveEditingOnBlur={propertyFailure !== null}
                            ariaLabel={`${property.key} property`}
                            ariaDescribedBy={describedBy}
                            commitOnBlur
                            onEdit={() => openEditor(property.key)}
                            onCancel={() => discardDraft(property.key)}
                            onCommit={(value, hint) => {
                              void saveProperty(property, value, hint);
                            }}
                            onCommitNext={(value, hint) => {
                              void saveProperty(property, value, hint, 1);
                            }}
                            onCommitPrevious={(value, hint) => {
                              void saveProperty(property, value, hint, -1);
                            }}
                          />
                        ) : (
                          <p
                            aria-describedby={provenanceId}
                            className="m-0 break-words text-[13.5px] text-ink-2"
                          >
                            {displayPropertyValue(property)}
                          </p>
                        )}

                        <ul
                          id={provenanceId}
                          className="sr-only"
                          style={{ opacity: 0 }}
                        >
                          {property.declarations.map((declaration) => (
                            <li
                              key={declaration.base.slug}
                              className="list-none text-[12px] leading-relaxed text-mute"
                            >
                              {declaration.base.name} ({declaration.base.slug})
                              · {describeDefinition(declaration.definition)}
                            </li>
                          ))}
                        </ul>

                        {savingKey === property.key ? (
                          <p
                            role="status"
                            className="mt-1 mb-0 text-[12px] text-mute"
                          >
                            Saving {property.key}…
                          </p>
                        ) : null}

                        {propertyFailure ? (
                          <div id={errorId} className="mt-1">
                            <p
                              role="alert"
                              className="m-0 text-[13px] text-hot"
                            >
                              {propertyFailure.message}
                            </p>
                            <div className="mt-1 flex flex-wrap gap-1.5">
                              {propertyFailure.conflict ? (
                                <button
                                  type="button"
                                  className={ACTION_CLASS}
                                  onMouseDown={(event) =>
                                    event.preventDefault()
                                  }
                                  onClick={retryProjection}
                                >
                                  Reload current properties
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className={ACTION_CLASS}
                                  onMouseDown={(event) =>
                                    event.preventDefault()
                                  }
                                  onClick={() => {
                                    void saveProperty(
                                      property,
                                      propertyFailure.value,
                                      propertyFailure.hint,
                                    );
                                  }}
                                >
                                  Retry saving {property.key}
                                </button>
                              )}
                              <button
                                type="button"
                                className={ACTION_CLASS}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => discardDraft(property.key)}
                              >
                                Discard {property.key} draft
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </section>
  );
}
