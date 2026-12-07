import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type {
  BaseFile,
  BaseMemberDiagnostic,
  PropertyDefinition,
} from "#/api/bases";
import { ensureProject } from "#/api/projects";
import { KindSelect } from "#/components/codex/KindSelect";
import { ProjectCombo } from "#/components/codex/ProjectCombo";
import { buttonStyles } from "#/components/ui/button";
import { TagInput } from "#/components/ui/tag-input";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import type { Kind } from "#/lib/kind";
import { type CellValue, useInitialFocus } from "./cells/types";
import { EditableCell } from "./EditableCell";
import {
  type BaseMemberDraftField,
  type BaseMemberDraftValue,
  initialMemberDraft,
  SYSTEM_FIELDS,
} from "./member-draft";
import { optionValue } from "./property-options";
import { builtInFieldLabel } from "./property-schema";

export interface BaseMemberDraftProps {
  fields: BaseMemberDraftField[];
  /** The Base's `{field}` title template, when it declares one. */
  titleTemplate?: string;
  templates?: BaseFile["templates"];
  initialTemplate?: string;
  initialGroup?: { key: string; value: CellValue };
  projects: string[];
  isSaving: boolean;
  isSaveDisabled: boolean;
  diagnostics: BaseMemberDiagnostic[];
  summaryError?: string;
  onSave(value: BaseMemberDraftValue): void;
  onCancel(): void;
  onChange?(): void;
}

function fieldLabel(key: string): string {
  return builtInFieldLabel(key)
    .replace(/^sys\.|^prop\./, "")
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

/** How a forced value reads to the author. The draft states it rather than
 * applying it silently, so nothing reaches the page as hidden metadata. */
function implicationText(field: BaseMemberDraftField): string | undefined {
  if (!field.implied) return undefined;
  if (field.implied.kind === "fixed") {
    return `The Base fixes this to ${formatImplied(field.implied.value)}.`;
  }
  const values = field.implied.values.map(formatImplied);
  if (values.length === 0) return undefined;
  const list =
    values.length === 1
      ? values[0]
      : `${values.slice(0, -1).join(", ")} or ${values[values.length - 1]}`;
  return `The Base allows ${list}.`;
}

/** Fill a Base's `{field}` title template from the draft's current values. A
 * field with no value contributes nothing, so a partly filled draft still
 * proposes a title. */
export function resolveTitleTemplate(
  template: string,
  fields: Record<string, CellValue>,
): string {
  const filled = template.replace(
    /\{([^{}]*)\}/g,
    (_match, placeholder: string) => {
      const key = placeholder.trim();
      const value =
        fields[key] ??
        (key.startsWith("sys.")
          ? fields[key.slice(4)]
          : key.startsWith("prop.") &&
              !Object.hasOwn(SYSTEM_FIELDS, key.slice(5))
            ? fields[key.slice(5)]
            : undefined);
      if (Array.isArray(value)) {
        return value.filter((item) => item != null).join(", ");
      }
      if (value == null || typeof value === "object") return "";
      return String(value);
    },
  );
  // An unfilled placeholder leaves its separator behind — "Le Guin —" — so
  // trim punctuation the template only meant to sit between two values.
  return filled
    .replace(/\s+/g, " ")
    .replace(/^[\s\p{Pd}:,/|·]+/u, "")
    .replace(/[\s\p{Pd}:,/|·]+$/u, "");
}

function formatImplied(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function requirementText(field: BaseMemberDraftField): string | undefined {
  if (field.membership && field.viewOnly && field.embedOnly) {
    return "Required for base membership, the active view, and the embedded filter.";
  }
  if (field.membership && field.viewOnly) {
    return "Required for base membership and the active view.";
  }
  if (field.membership && field.embedOnly) {
    return "Required for base membership and the embedded filter.";
  }
  if (field.viewOnly && field.embedOnly) {
    return "Required for the active view and the embedded filter.";
  }
  if (field.membership) return "Required for base membership.";
  if (field.viewOnly) return "Required for the active view.";
  if (field.embedOnly) return "Required for the embedded filter.";
  return undefined;
}

function fieldDescription(field: BaseMemberDraftField): string | undefined {
  const parts = [
    field.definition?.description,
    requirementText(field),
    implicationText(field),
    field.definition?.default != null
      ? `Default: ${formatImplied(field.definition.default)}. Membership rules take precedence over templates and defaults.`
      : undefined,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** A choice narrows a declared option list to what the Base still allows, so
 * the control cannot offer a value the server would reject. */
function narrowedDefinition(
  field: BaseMemberDraftField,
  definition: PropertyDefinition,
): PropertyDefinition {
  if (field.implied?.kind !== "choice") return definition;
  const declared = definition.options;
  if (!declared?.length && definition.type !== "status") return definition;
  const allowed = new Set(
    field.implied.values.filter(
      (value): value is string => typeof value === "string",
    ),
  );
  const options = declared?.length
    ? declared.filter((option) => allowed.has(optionValue(option)))
    : [...allowed];
  return options.length > 0 ? { ...definition, options } : definition;
}

interface DraftFieldControlProps {
  field: BaseMemberDraftField;
  value: CellValue | undefined;
  projects: string[];
  describedBy?: string;
  onCreatingProject(creating: boolean): void;
  onChange(key: string, value: CellValue): void;
}

function DraftFieldControl({
  field,
  value,
  projects,
  describedBy,
  onCreatingProject,
  onChange,
}: DraftFieldControlProps) {
  const label = `New member — ${fieldLabel(field.key)}`;

  if (field.kind === "kind") {
    return (
      <KindSelect
        value={(typeof value === "string" ? value : "NOTE") as Kind}
        inferred={false}
        ariaLabel={label}
        ariaDescribedBy={describedBy}
        onAssign={(kind) => onChange(field.key, kind)}
      />
    );
  }

  if (field.kind === "project") {
    return (
      <div data-draft-editor="project">
        <ProjectCombo
          value={typeof value === "string" ? value : null}
          options={projects}
          ariaLabel={label}
          ariaDescribedBy={describedBy}
          onCreate={ensureProject}
          onCreatingChange={onCreatingProject}
          onAssign={(project) => onChange(field.key, project)}
          onClear={() => onChange(field.key, null)}
        />
      </div>
    );
  }

  if (field.kind === "tags" || field.kind === "aliases") {
    return (
      <div data-draft-editor>
        <TagInput
          label={fieldLabel(field.key)}
          values={
            Array.isArray(value)
              ? value.filter((item): item is string => typeof item === "string")
              : []
          }
          ariaLabel={label}
          ariaDescribedBy={describedBy}
          onChange={(values) => onChange(field.key, values)}
          placeholder="Add value"
        />
      </div>
    );
  }

  if (field.kind === "property" && field.definition) {
    return (
      <div data-draft-editor>
        <EditableCell
          value={value ?? null}
          definition={narrowedDefinition(field, field.definition)}
          ariaLabel={label}
          commitOnBlur
          ariaDescribedBy={describedBy}
          onCommit={(next) => onChange(field.key, next)}
        />
      </div>
    );
  }

  return null;
}

function focusFirstControl(container: HTMLElement | null): void {
  container
    ?.querySelector<HTMLElement>(
      'input:not([type="hidden"]):not([disabled]), button:not([disabled]), select:not([disabled])',
    )
    ?.focus();
}

export function BaseMemberDraft({
  fields,
  projects,
  isSaving,
  isSaveDisabled,
  diagnostics,
  summaryError,
  titleTemplate,
  templates,
  initialTemplate,
  initialGroup,
  onSave,
  onCancel,
  onChange,
}: BaseMemberDraftProps) {
  const [creatingProject, setCreatingProject] = useState(false);
  const [draft, setDraft] = useState(() => {
    const initial = initialMemberDraft(
      fields,
      templates?.find(({ name }) => name === initialTemplate),
      initialGroup,
    );
    if (!initial.title && titleTemplate)
      initial.title = resolveTitleTemplate(titleTemplate, initial.fields);
    return initial;
  });
  const [titleError, setTitleError] = useState<string>();
  // The template proposes a title only while the author has not written one.
  const [titleAuthored, setTitleAuthored] = useState(() =>
    Boolean(
      initialMemberDraft(
        fields,
        templates?.find(({ name }) => name === initialTemplate),
        initialGroup,
      ).title,
    ),
  );
  const draftRef = useRef(draft);
  const fieldNodes = useRef(new Map<string, HTMLElement>());
  const descriptionPrefix = useId();

  const titleInputRef = useInitialFocus<HTMLInputElement>();

  const updateDraft = (next: BaseMemberDraftValue) => {
    draftRef.current = next;
    setDraft(next);
    onChange?.();
  };

  const updateField = (key: string, value: CellValue) => {
    const fields = { ...draftRef.current.fields, [key]: value };
    const proposed =
      titleTemplate && !titleAuthored
        ? resolveTitleTemplate(titleTemplate, fields)
        : undefined;
    updateDraft({
      ...draftRef.current,
      ...(proposed === undefined ? {} : { title: proposed }),
      fields,
    });
    if (proposed !== undefined && proposed.trim() !== "") {
      setTitleError(undefined);
    }
  };

  const updateTitle = (title: string) => {
    if (title.trim() !== "") setTitleError(undefined);
    setTitleAuthored(true);
    updateDraft({ ...draftRef.current, title });
  };

  const submit = () => {
    if (isSaving || isSaveDisabled || creatingProject) return;
    if (draftRef.current.title.trim() === "") {
      setTitleError("Title is required.");
      focusFirstControl(fieldNodes.current.get("title") ?? null);
      return;
    }
    onSave(draftRef.current);
  };

  const commitActiveEditor = () => {
    const active = document.activeElement;
    if (
      !(active instanceof HTMLElement) ||
      !active.closest("[data-draft-editor]")
    ) {
      return;
    }
    active.dispatchEvent(
      new globalThis.KeyboardEvent("keydown", {
        // Complete listed projects, never activate a highlighted Create row
        // as a side effect of saving the member.
        key: active.closest('[data-draft-editor="project"]') ? "Tab" : "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
  };

  useEffect(() => {
    for (const diagnostic of diagnostics) {
      if (!diagnostic.field) continue;
      const node = fieldNodes.current.get(diagnostic.field);
      if (node) {
        focusFirstControl(node);
        return;
      }
    }
  }, [diagnostics]);

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (isSaving) return;
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
      return;
    }
    if (isSaveDisabled) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      commitActiveEditor();
      submit();
    }
  };

  const handleSavePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (!event.defaultPrevented) commitActiveEditor();
  };

  const alertMessage =
    summaryError ??
    titleError ??
    (diagnostics.length > 0
      ? "Please correct the highlighted fields."
      : undefined);

  return (
    <form
      aria-label="New base member"
      className="rounded-xl bg-sink"
      onKeyDown={handleKeyDown}
    >
      <fieldset disabled={isSaving} className="m-0 border-0 p-0">
        <legend className="sr-only">New base member</legend>
        {(templates?.length ?? 0) > 0 && (
          <label className="block p-2 text-sm text-mute">
            Row template
            <select
              aria-label="Row template"
              value={draft.template ?? ""}
              className={cn(
                "ml-2 rounded-lg bg-raise p-2 text-ink",
                FOCUS_RING_NATIVE,
              )}
              disabled={creatingProject}
              onChange={(event) => {
                const next = initialMemberDraft(
                  fields,
                  templates?.find(({ name }) => name === event.target.value),
                  initialGroup,
                );
                setTitleAuthored(Boolean(next.title));
                if (!next.title && titleTemplate)
                  next.title = resolveTitleTemplate(titleTemplate, next.fields);
                setTitleError(undefined);
                updateDraft(next);
              }}
            >
              <option value="">Defaults only</option>
              {templates?.map(({ name }) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
            <span className="mt-1 block">
              Choosing a template replaces draft prefills. Membership rules take
              precedence; you can edit before creating.
            </span>
          </label>
        )}
        <div className="flex flex-wrap items-start gap-2 p-2">
          {fields.map((field) => {
            const key = field.key;
            const fieldDiagnostics = diagnostics.filter(
              (diagnostic) => diagnostic.field === key,
            );
            const requirement = fieldDescription(field);
            const localError = field.kind === "title" ? titleError : undefined;
            const idKey = encodeURIComponent(key).replaceAll("%", "_");
            const requirementId = requirement
              ? `${descriptionPrefix}-${idKey}-requirement`
              : undefined;
            const diagnosticId =
              fieldDiagnostics.length > 0
                ? `${descriptionPrefix}-${idKey}-diagnostic`
                : undefined;
            const localErrorId = localError
              ? `${descriptionPrefix}-${idKey}-local-error`
              : undefined;
            const describedBy =
              [requirementId, diagnosticId, localErrorId]
                .filter((id): id is string => Boolean(id))
                .join(" ") || undefined;
            const label = `New member — ${fieldLabel(field.key)}`;

            return (
              <div
                key={field.key}
                ref={(node) => {
                  if (node) fieldNodes.current.set(key, node);
                  else fieldNodes.current.delete(key);
                }}
                className="min-w-32 flex-1"
              >
                <span className="block text-[12.5px] text-mute">
                  {fieldLabel(field.key)}
                </span>
                {field.kind === "title" ? (
                  <input
                    ref={titleInputRef}
                    aria-label={label}
                    aria-describedby={describedBy}
                    value={draft.title}
                    onChange={(event) => updateTitle(event.target.value)}
                    className={cn(
                      "h-8 w-full rounded-lg bg-raise px-2.5 text-[13px] text-ink",
                      FOCUS_RING_NATIVE,
                    )}
                  />
                ) : (
                  <DraftFieldControl
                    field={field}
                    value={draft.fields[field.key]}
                    projects={projects}
                    describedBy={describedBy}
                    onCreatingProject={setCreatingProject}
                    onChange={updateField}
                  />
                )}
                {describedBy ? (
                  <div className="mt-1 text-[12.5px] text-mute">
                    {requirement ? (
                      <span id={requirementId}>{requirement}</span>
                    ) : null}
                    {diagnosticId ? (
                      <span id={diagnosticId} className="block text-hot">
                        {fieldDiagnostics.map((diagnostic) => (
                          <span
                            key={`${diagnostic.filter_path ?? "field"}-${diagnostic.message}`}
                            className="block"
                          >
                            {diagnostic.message}
                          </span>
                        ))}
                      </span>
                    ) : null}
                    {localError ? (
                      <span id={localErrorId} className="block text-hot">
                        {localError}
                      </span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          <label className="basis-full text-sm text-mute">
            Body (optional)
            <textarea
              aria-label="New member — Body"
              value={draft.body ?? ""}
              onChange={(event) =>
                updateDraft({ ...draftRef.current, body: event.target.value })
              }
              className={cn(
                "mt-1 block min-h-20 w-full rounded-lg bg-raise p-2 text-ink",
                FOCUS_RING_NATIVE,
              )}
            />
          </label>
          <div className="flex items-center gap-1 self-end">
            <button
              type="button"
              aria-label="Save new member"
              disabled={isSaveDisabled || creatingProject}
              onPointerDown={handleSavePointerDown}
              onClick={submit}
              className={buttonStyles(
                "primary",
                "sm",
                "disabled:cursor-not-allowed disabled:opacity-50",
              )}
            >
              Save
            </button>
            <button
              type="button"
              aria-label="Cancel new member"
              onClick={onCancel}
              className={buttonStyles(
                "secondary",
                "sm",
                "disabled:cursor-not-allowed disabled:opacity-50",
              )}
            >
              Cancel
            </button>
          </div>
        </div>
      </fieldset>
      {alertMessage ? (
        <div role="alert" className="px-4 py-2.5 text-[13px] text-hot">
          {alertMessage}
        </div>
      ) : null}
    </form>
  );
}
