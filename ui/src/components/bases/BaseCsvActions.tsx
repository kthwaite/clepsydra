import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import {
  type BaseCsvMapping,
  type BaseCsvPreviewResponse,
  type BaseCsvQuery,
  type BaseCsvRowOutcome,
  exportBaseCsv,
  getBaseCsvDefinition,
  importBaseCsvRows,
  previewBaseCsv,
  previewNewBaseCsv,
} from "#/api/base-csv";
import type {
  BaseDetailResponse,
  BaseMutationResponse,
  CreateBaseRequest,
} from "#/api/bases";
import { formatApiError, isApiConflict, isApiError } from "#/api/error";
import {
  isValidBaseSlug,
  slugifyBaseName,
} from "#/components/bases/definition-model";
import { orderedOptions } from "#/components/bases/property-options";
import { SpreadsheetSource } from "#/components/bases/SpreadsheetSource";
import { Button } from "#/components/ui/button";
import { Checkbox } from "#/components/ui/checkbox";
import { Dialog } from "#/components/ui/dialog";
import { Select, SelectItem } from "#/components/ui/select";
import { TextField } from "#/components/ui/text-field";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";

export interface BaseCsvActionsProps {
  slug: string;
  view: string;
  query: BaseCsvQuery;
  onImported?: () => void;
}

export function BaseCsvActions(props: BaseCsvActionsProps) {
  const [open, setOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string>();

  async function download() {
    if (exporting) return;
    setExporting(true);
    setError(undefined);
    try {
      const blob = await exportBaseCsv(props.slug, props.view, props.query);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${props.slug}-${props.view.replace(/[^a-zA-Z0-9_-]+/g, "-")}.csv`;
      document.body.append(link);
      link.click();
      link.remove();
      // Let the browser begin consuming the object URL before releasing it.
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      setError(formatApiError(error, "CSV could not be exported."));
    } finally {
      setExporting(false);
    }
  }

  return (
    <>
      <Button
        variant="ghost"
        onPress={() => void download()}
        isDisabled={exporting}
      >
        {exporting ? "Exporting…" : "Export CSV"}
      </Button>
      <Button variant="ghost" onPress={() => setOpen(true)}>
        Import spreadsheet
      </Button>
      {error && (
        <p role="alert" className="text-xs text-hot">
          {error}
        </p>
      )}
      {open && (
        <BaseCsvImportDialog
          key={JSON.stringify([props.slug, props.view, props.query.filter])}
          existing={props}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

type CreateImportedBase = (
  base: CreateBaseRequest,
) => Promise<BaseMutationResponse>;

export function CreateBaseFromFile({
  onCreate,
}: {
  onCreate: CreateImportedBase;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" onPress={() => setOpen(true)}>
        Create Base from file
      </Button>
      {open && (
        <BaseCsvImportDialog
          createBase={onCreate}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

const SYSTEM_FIELDS = ["title", "kind", "project", "tags", "aliases"];
const SKIP = "__skip__";
const CUSTOM = "__custom__";

function displayValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value;
  return JSON.stringify(value) ?? String(value);
}

function BaseCsvImportDialog({
  existing,
  createBase,
  onClose,
}: (
  | { existing: BaseCsvActionsProps; createBase?: never }
  | { existing?: never; createBase: CreateImportedBase }
) & { onClose: () => void }) {
  const client = useQueryClient();
  const [csv, setCsv] = useState("");
  const [sourceVersion, setSourceVersion] = useState(0);
  const [reading, setReading] = useState(false);
  const [name, setName] = useState("Imported spreadsheet");
  const [slug, setSlug] = useState("imported-spreadsheet");
  const [nameEdited, setNameEdited] = useState(false);
  const [slugEdited, setSlugEdited] = useState(false);
  const [draft, setDraft] = useState<CreateBaseRequest>();
  const [created, setCreated] = useState<BaseMutationResponse>();
  const [creationUncertain, setCreationUncertain] = useState(false);
  const [definition, setDefinition] = useState<BaseDetailResponse>();
  const [preview, setPreview] = useState<BaseCsvPreviewResponse>();
  const [mappings, setMappings] = useState<BaseCsvMapping[]>([]);
  const [customColumns, setCustomColumns] = useState<number[]>([]);
  const [current, setCurrent] = useState(false);
  const [approved, setApproved] = useState(false);
  const [outcomes, setOutcomes] = useState<BaseCsvRowOutcome[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<"preview" | "import">();
  const working = useRef(false);
  const sourceLocked = !!created || creationUncertain || outcomes.length > 0;
  const blocked = !!busy || reading;
  const validDestination =
    !!existing || (!!name.trim() && isValidBaseSlug(slug));
  const filter = draft?.definition.filter;
  const membershipTag = filter && "value" in filter ? filter.value : undefined;
  const existingSlug = existing?.slug ?? created?.slug;
  const view = existing?.view ?? draft?.definition.views?.[0]?.name;
  let successCount = 0;
  let uncertainCount = 0;
  for (const outcome of outcomes) {
    if (outcome.status === "created") successCount++;
    if (outcome.status === "uncertain") uncertainCount++;
  }
  const failedCount = outcomes.length - successCount - uncertainCount;
  const canApprove =
    current &&
    preview?.valid === true &&
    preview.rows.length > 0 &&
    preview.diagnostics.length === 0 &&
    preview.rows.every((row) => row.diagnostics.length === 0);
  // Source and mappings stay locked after the first row attempt.
  const pendingCount =
    (preview?.rows.length ?? 0) - successCount - uncertainCount;
  const targets = [
    ...new Set([
      ...SYSTEM_FIELDS,
      ...(definition?.properties ?? []).map(
        (property) => `prop.${property.key}`,
      ),
      ...(preview?.declarations ?? []).map(
        (property) => `prop.${property.key}`,
      ),
      ...mappings.flatMap((mapping) => (mapping.field ? [mapping.field] : [])),
    ]),
  ];

  function invalidatePreview() {
    setCurrent(false);
    setApproved(false);
    setError(undefined);
  }

  function changeName(value: string) {
    setName(value);
    if (!slugEdited) setSlug(slugifyBaseName(value));
    invalidatePreview();
  }

  function changeCsv(value: string, suggestedName?: string) {
    if (!existing && !nameEdited && suggestedName) changeName(suggestedName);
    setDraft(undefined);
    setCsv(value);
    setMappings([]);
    setCustomColumns([]);
    setPreview(undefined);
    invalidatePreview();
  }

  function changeMapping(column: number, field: string | null) {
    setMappings((rows) =>
      rows.map((mapping) =>
        mapping.column === column ? { ...mapping, field } : mapping,
      ),
    );
    invalidatePreview();
  }

  async function review() {
    if (
      working.current ||
      reading ||
      !csv.trim() ||
      !validDestination ||
      creationUncertain
    )
      return;
    working.current = true;
    setBusy("preview");
    invalidatePreview();
    try {
      const overrides = mappings.length
        ? mappings.map(({ column, field }) => ({ column, field }))
        : undefined;
      let result: BaseCsvPreviewResponse;
      if (existingSlug && view) {
        const latest = await getBaseCsvDefinition(existingSlug);
        if (
          created &&
          (!latest.filter ||
            !("value" in latest.filter) ||
            latest.filter.field !== "tags" ||
            latest.filter.op !== "contains" ||
            latest.filter.value !== membershipTag)
        ) {
          throw new Error(
            "The Base membership rule changed. Open the Base to review it before importing more rows.",
          );
        }
        setDefinition(latest);
        result = await previewBaseCsv(existingSlug, view, {
          base_revision: latest.revision,
          csv,
          mappings: overrides,
          embed_filter: existing?.query.filter,
        });
      } else {
        const proposed = await previewNewBaseCsv({
          name: name.trim(),
          slug,
          csv,
          mappings: overrides,
        });
        result = proposed.preview;
        setDraft(proposed.base);
      }
      setPreview(result);
      setMappings(result.mappings);
      setCurrent(true);
    } catch (error) {
      setError(
        formatApiError(error, "The spreadsheet could not be previewed."),
      );
    } finally {
      setBusy(undefined);
      working.current = false;
    }
  }

  async function apply() {
    if (
      working.current ||
      !canApprove ||
      !approved ||
      !preview ||
      !view ||
      creationUncertain ||
      pendingCount === 0
    )
      return;
    working.current = true;
    setBusy("import");
    setError(undefined);
    try {
      const options = {
        view,
        preview,
        approved,
        previous: outcomes,
        onOutcome: (outcome: BaseCsvRowOutcome) =>
          setOutcomes((rows) =>
            [
              ...rows.filter((entry) => entry.row !== outcome.row),
              outcome,
            ].sort((a, b) => a.row - b.row),
          ),
      };
      if (existingSlug && definition) {
        await importBaseCsvRows(
          {
            ...options,
            slug: existingSlug,
            definition,
            embedFilter: existing?.query.filter,
          },
          client,
        );
      } else if (draft && !created && createBase) {
        let destination: BaseMutationResponse;
        try {
          destination = await createBase(draft);
        } catch (error) {
          if (!isApiError(error) || (error.status ?? 500) >= 500) {
            setCreationUncertain(true);
            setError(
              "The Base creation response was lost. No rows were attempted. Check the Bases registry before starting another import.",
            );
          } else {
            setError(
              formatApiError(
                error,
                "The Base could not be created. No rows were attempted.",
              ),
            );
          }
          return;
        }
        setCreated(destination);
        await importBaseCsvRows(
          {
            ...options,
            slug: destination.slug,
            revision: destination.revision,
          },
          client,
        );
      }
    } catch (error) {
      setError(
        isApiConflict(error)
          ? "The Base definition changed. No further rows were attempted. Preview again to review the latest schema before retrying."
          : formatApiError(
              error,
              "CSV could not be imported. Preview again before retrying.",
            ),
      );
    } finally {
      setCurrent(false);
      setApproved(false);
      setBusy(undefined);
      working.current = false;
      existing?.onImported?.();
    }
  }

  function reset() {
    changeCsv("");
    setOutcomes([]);
    setDefinition(undefined);
    setSourceVersion((version) => version + 1);
  }

  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open && !working.current) onClose();
      }}
      title={existing ? "Import spreadsheet" : "Create Base from file"}
      description="Map columns, review inferred types and diagnostics, then approve the import."
      size="full"
      isDismissable={!busy}
      isCloseDisabled={!!busy}
      footer={
        <>
          <Button variant="secondary" onPress={onClose} isDisabled={!!busy}>
            Close
          </Button>
          <Button
            variant="secondary"
            onPress={() => void review()}
            isDisabled={
              blocked ||
              creationUncertain ||
              !validDestination ||
              !csv.trim() ||
              (sourceLocked && pendingCount === 0)
            }
          >
            {busy === "preview" ? "Previewing…" : "Preview import"}
          </Button>
          <Button
            variant="primary"
            onPress={() => void apply()}
            isDisabled={
              blocked || !canApprove || !approved || pendingCount === 0
            }
          >
            {busy === "import"
              ? "Importing…"
              : sourceLocked
                ? "Retry failed rows"
                : existing
                  ? "Import rows"
                  : "Create Base and import rows"}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <p className="text-sm text-mute">
          No pages or property declarations are written by preview. Import
          creates new pages; it does not update existing pages. Read-only system
          columns (such as ID, path, and timestamps) are ignored by automatic
          mapping. Skipped columns are listed below. Page bodies and row
          templates are not imported.
        </p>
        <SpreadsheetSource
          key={sourceVersion}
          csv={csv}
          disabled={!!busy || sourceLocked}
          onChange={changeCsv}
          onBusyChange={setReading}
        />
        {!existing && (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField
              label="Base name"
              value={name}
              isDisabled={blocked || sourceLocked}
              onChange={(value) => {
                setNameEdited(true);
                changeName(value);
              }}
            />
            <TextField
              label="Base slug"
              value={slug}
              isDisabled={blocked || sourceLocked}
              description="Vault filename: letters, numbers, underscores, and hyphens."
              isInvalid={!isValidBaseSlug(slug)}
              onChange={(value) => {
                setSlugEdited(true);
                setSlug(value);
                invalidatePreview();
              }}
            />
          </div>
        )}
        {draft && (
          <section aria-label="Base destination" className="space-y-2 text-sm">
            <h3 className="font-[800] tracking-[-0.025em] text-xl text-ink">
              {created ? "Created Base" : "Proposed Base"}:{" "}
              {draft.definition.name}
            </h3>
            {typeof membershipTag === "string" && (
              <p>Membership tag: {membershipTag}</p>
            )}
            <p>
              View columns: {draft.definition.views?.[0]?.columns?.join(", ")}
            </p>
            {created && !busy && (
              <a
                className={`text-accent underline ${FOCUS_RING_NATIVE}`}
                href={`/bases/${encodeURIComponent(created.slug)}`}
              >
                Open {created.name}
              </a>
            )}
          </section>
        )}
        {mappings.length > 0 && (
          <section aria-label="Column mapping" className="space-y-3">
            <h3 className="font-[800] tracking-[-0.025em] text-xl text-ink">
              Column mapping
            </h3>
            <p className="text-sm text-mute">
              Suggestions match headers without case sensitivity. Choose a
              field, skip a column, or enter a new property name. Changes
              require another preview.
            </p>
            {mappings.map((mapping) => (
              <div
                key={mapping.column}
                className="grid gap-2 bg-ground p-3 sm:grid-cols-2"
              >
                <Select
                  label={`Map column ${mapping.column + 1}: ${mapping.header}`}
                  value={
                    customColumns.includes(mapping.column)
                      ? CUSTOM
                      : (mapping.field ?? SKIP)
                  }
                  onChange={(key) => {
                    if (key === CUSTOM) {
                      setCustomColumns((columns) => [
                        ...columns,
                        mapping.column,
                      ]);
                      invalidatePreview();
                    } else {
                      setCustomColumns((columns) =>
                        columns.filter((column) => column !== mapping.column),
                      );
                      changeMapping(
                        mapping.column,
                        key === SKIP || key === null ? null : String(key),
                      );
                    }
                  }}
                  isDisabled={blocked || sourceLocked}
                >
                  <SelectItem id={SKIP}>Skip / ignore this column</SelectItem>
                  {targets.map((target) => (
                    <SelectItem key={target} id={target}>
                      {target}
                    </SelectItem>
                  ))}
                  <SelectItem id={CUSTOM}>Custom property name…</SelectItem>
                </Select>
                {customColumns.includes(mapping.column) && (
                  <TextField
                    label={`Property for ${mapping.header}`}
                    value={mapping.field ?? ""}
                    onChange={(value) => changeMapping(mapping.column, value)}
                    isDisabled={blocked || sourceLocked}
                    description="Use prop.name for a custom property; its type is inferred on preview."
                  />
                )}
                {mapping.field === null && (
                  <p className="text-sm text-mute">
                    Ignored: {mapping.header || `column ${mapping.column + 1}`}
                  </p>
                )}
              </div>
            ))}
          </section>
        )}
        {preview && (
          <>
            {!current && !busy && !creationUncertain && pendingCount > 0 && (
              <p role="status" className="text-sm text-mute">
                Preview again before importing. Successful rows will not be
                created again.
              </p>
            )}
            {preview.declarations.length > 0 && (
              <section aria-label="Proposed properties" className="space-y-2">
                <h3 className="font-[800] tracking-[-0.025em] text-xl text-ink">
                  Proposed properties
                </h3>
                <ul className="space-y-1 text-sm">
                  {preview.declarations.map((property) => (
                    <li key={property.key}>
                      {property.key}: {property.definition.type}
                      {property.definition.options?.length
                        ? ` (${orderedOptions(property.definition).join("; ")})`
                        : ""}
                    </li>
                  ))}
                </ul>
                <p className="text-sm text-mute">
                  Approval adds these declarations to the Base before any pages
                  are created. Existing page values are unchanged.
                </p>
              </section>
            )}
            {preview.diagnostics.length > 0 && (
              <section aria-label="Import diagnostics" className="space-y-2">
                <h3 className="font-[800] tracking-[-0.025em] text-xl text-ink">
                  Import blocked
                </h3>
                <ul className="space-y-1 text-sm text-hot">
                  {preview.diagnostics.map((diagnostic) => (
                    <li key={JSON.stringify(diagnostic)}>
                      {diagnostic.row != null ? `Row ${diagnostic.row}: ` : ""}
                      {diagnostic.field ? `${diagnostic.field}: ` : ""}
                      {diagnostic.message}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <div className="max-h-80 overflow-auto bg-ground p-3">
              <table className="w-full text-left text-sm">
                <caption className="pb-3 text-left text-mute">
                  Preview: {preview.rows.length} rows. All rows must validate
                  before import.
                </caption>
                <thead>
                  <tr>
                    <th scope="col" className="p-2">
                      Import row
                    </th>
                    <th scope="col" className="p-2">
                      Title
                    </th>
                    <th scope="col" className="p-2">
                      Fields
                    </th>
                    <th scope="col" className="p-2">
                      Diagnostics
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rows.map((row) => (
                    <tr key={row.row}>
                      <th scope="row" className="p-2 font-normal">
                        {row.row}
                      </th>
                      <td className="p-2">
                        {row.title || "From title template"}
                      </td>
                      <td className="p-2">
                        {Object.entries(row.fields).map(([key, value]) => (
                          <div key={key}>
                            {key}: {displayValue(value)}
                          </div>
                        ))}
                      </td>
                      <td className="p-2">
                        {row.diagnostics.length
                          ? row.diagnostics
                              .map((diagnostic) => diagnostic.message)
                              .join("; ")
                          : "Valid"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Checkbox
              isSelected={approved}
              onChange={setApproved}
              isDisabled={blocked || !canApprove || pendingCount === 0}
            >
              {!existing && !created
                ? "I approve creating this Base and importing the valid rows"
                : preview.declarations.length > 0
                  ? "I approve these new property declarations and the valid rows for import"
                  : "I approve these valid rows for import"}
            </Checkbox>
          </>
        )}
        {outcomes.length > 0 && (
          <section aria-label="Import outcomes" className="space-y-3">
            <h3 className="font-[800] tracking-[-0.025em] text-xl text-ink">
              Import outcomes
            </h3>
            <p role="status">
              {successCount} created · {failedCount} failed · {uncertainCount}{" "}
              uncertain
            </p>
            <ul className="space-y-2 text-sm">
              {outcomes.map((outcome) => (
                <li key={outcome.row}>
                  Row {outcome.row}:{" "}
                  {outcome.status === "created"
                    ? `Created ${outcome.page.title} (${outcome.page.path})`
                    : `${outcome.status === "uncertain" ? "Uncertain" : "Failed"} — ${outcome.message}`}
                </li>
              ))}
            </ul>
            {failedCount > 0 && (
              <p className="text-sm text-mute">
                Preview again to retry confirmed failures. The source and
                mappings stay locked. Successful and uncertain rows are never
                retried.
              </p>
            )}
            {existing && (
              <Button variant="secondary" onPress={reset} isDisabled={blocked}>
                Start another import
              </Button>
            )}
          </section>
        )}
        {error && (
          <p role="alert" className="text-sm text-hot">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  );
}
