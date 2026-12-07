import { ArrowDown, ArrowUp, Pencil, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { PropertyDefinition, PropertyType } from "#/api/bases";
import { Button } from "#/components/ui/button";
import { IconButton } from "#/components/ui/icon-button";
import { Select, SelectItem } from "#/components/ui/select";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import type { DraftProperty } from "./definition-model";
import { moveItem } from "./definition-model";
import { EditableCell } from "./EditableCell";
import { MoveButtons, ReorderHandle, useReorderable } from "./ordered-list";
import {
  appendOption,
  optionValue,
  orderedOptions,
  STATUS_GROUP_LABELS,
} from "./property-options";
import { DEFAULT_RATING_MAX, RATING_LIMIT } from "./rating";

export const PROPERTY_TYPES: readonly PropertyType[] = [
  "text",
  "number",
  "bool",
  "date",
  "datetime",
  "select",
  "multi_select",
  "status",
  "rating",
  "url",
  "relation",
];

export const PROPERTY_TYPE_LABELS: Record<PropertyType, string> = {
  text: "Text",
  number: "Number",
  bool: "Boolean",
  date: "Date",
  datetime: "Date and time",
  select: "Select",
  multi_select: "Multi-select",
  status: "Status",
  rating: "Rating",
  url: "URL",
  relation: "Relation",
};

const INPUT = cn(
  "block h-10 w-full rounded-full bg-sink px-4 text-[14px] text-ink placeholder:text-mute aria-[invalid=true]:ring-2 aria-[invalid=true]:ring-hot",
  FOCUS_RING_NATIVE,
);

function changePropertyType(
  property: DraftProperty,
  type: PropertyType,
): DraftProperty {
  return {
    ...property,
    definition: {
      ...property.definition,
      type,
      ...(type === "select" || type === "multi_select"
        ? { options: property.definition.options ?? [] }
        : {}),
      ...(type === "relation"
        ? { many: property.definition.many ?? true }
        : {}),
    },
  };
}

interface PropertyDefinitionEditorProps {
  property: DraftProperty;
  index: number;
  count: number;
  persisted: boolean;
  renaming: boolean;
  renameError?: string;
  onChange(property: DraftProperty): void;
  onMove(from: number, to: number): void;
  onReorder(
    sourcePropertyId: string,
    targetPropertyId: string,
    edge: "top" | "bottom",
  ): void;
  onHandleRef(propertyId: string, element: HTMLButtonElement | null): void;
  onRemove(property: DraftProperty): void;
  onRename(property: DraftProperty, key: string): void;
  onStartRename(property: DraftProperty): void;
  onCancelRename(property: DraftProperty): void;
  registerFocus(path: string, element: HTMLElement | null): void;
}

function OptionEditor({
  property,
  onChange,
}: {
  property: DraftProperty;
  onChange(property: DraftProperty): void;
}) {
  const options = property.definition.options ?? [];
  const [newOption, setNewOption] = useState("");
  const [editingOption, setEditingOption] = useState<string>();
  const [editingValue, setEditingValue] = useState("");
  const [optionError, setOptionError] = useState<string>();

  function commitOptions(next: typeof options) {
    onChange({
      ...property,
      definition: { ...property.definition, options: next },
    });
  }

  function replaceOption(index: number, option: (typeof options)[number]) {
    commitOptions(
      options.map((entry, position) => (position === index ? option : entry)),
    );
  }

  function validateOption(value: string, previous?: string) {
    const key = value.trim();
    if (!key) return "Option name is required.";
    if (key !== previous && options.some((entry) => optionValue(entry) === key))
      return "That option already exists.";
    return undefined;
  }

  function addOption() {
    const error = validateOption(newOption);
    setOptionError(error);
    if (error) return;
    onChange({
      ...property,
      definition: appendOption(property.definition, newOption.trim()),
    });
    setNewOption("");
  }

  return (
    <fieldset className="m-0 min-w-0 p-0">
      <legend className="p-0 text-[12.5px] text-mute">Options</legend>
      {options.length === 0 ? (
        <p className="mt-1.5 text-[13px] leading-normal text-mute">
          <strong className="font-medium text-ink">Open vocabulary</strong>
          {" — observed values remain valid and available for completion."}
        </p>
      ) : (
        <ol
          className="mt-1.5 flex flex-col gap-1"
          aria-label={`Options for ${property.key}`}
        >
          {options.map((entry, optionIndex) => {
            const option = optionValue(entry);
            return (
              <li
                key={option}
                className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 rounded-[10px] bg-ground py-0.5 pr-1.5 pl-3"
              >
                {editingOption === option ? (
                  <>
                    <label
                      className="sr-only"
                      htmlFor={`${property.id}-option-${optionIndex}`}
                    >
                      Option name for {option}
                    </label>
                    <input
                      id={`${property.id}-option-${optionIndex}`}
                      value={editingValue}
                      onChange={(event) => setEditingValue(event.target.value)}
                      className={cn(INPUT, "h-8 min-w-0 flex-1 bg-raise")}
                    />
                    <Button
                      size="sm"
                      variant="primary"
                      aria-label={`Save option ${option}`}
                      onPress={() => {
                        const error = validateOption(editingValue, option);
                        setOptionError(error);
                        if (error) return;
                        const value = editingValue.trim();
                        replaceOption(
                          optionIndex,
                          typeof entry === "string"
                            ? value
                            : { ...entry, value },
                        );
                        setEditingOption(undefined);
                      }}
                    >
                      Save
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() => setEditingOption(undefined)}
                    >
                      Cancel
                    </Button>
                  </>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 break-words text-[14px] text-ink">
                      {option}
                    </span>
                    {property.definition.type === "status" && (
                      <select
                        aria-label={`Lifecycle group for ${option}`}
                        className={cn(
                          "rounded-full bg-sink px-2 py-1 text-sm",
                          FOCUS_RING_NATIVE,
                        )}
                        value={typeof entry === "string" ? "" : entry.group}
                        onChange={(event) => {
                          const group = event.target.value;
                          if (
                            group === "todo" ||
                            group === "in_progress" ||
                            group === "complete"
                          ) {
                            replaceOption(optionIndex, {
                              value: option,
                              group,
                            });
                          } else {
                            replaceOption(optionIndex, option);
                          }
                        }}
                      >
                        <option value="">Ungrouped</option>
                        {Object.entries(STATUS_GROUP_LABELS).map(
                          ([key, label]) => (
                            <option key={key} value={key}>
                              {label}
                            </option>
                          ),
                        )}
                      </select>
                    )}
                    <IconButton
                      aria-label={`Move ${option} up`}
                      isDisabled={optionIndex === 0}
                      onPress={() =>
                        commitOptions(
                          moveItem(options, optionIndex, optionIndex - 1),
                        )
                      }
                    >
                      <ArrowUp />
                    </IconButton>
                    <IconButton
                      aria-label={`Move ${option} down`}
                      isDisabled={optionIndex === options.length - 1}
                      onPress={() =>
                        commitOptions(
                          moveItem(options, optionIndex, optionIndex + 1),
                        )
                      }
                    >
                      <ArrowDown />
                    </IconButton>
                    <IconButton
                      aria-label={`Rename ${option}`}
                      onPress={() => {
                        setEditingOption(option);
                        setEditingValue(option);
                        setOptionError(undefined);
                      }}
                    >
                      <Pencil />
                    </IconButton>
                    <IconButton
                      aria-label={`Remove ${option}`}
                      onPress={() =>
                        commitOptions(
                          options.filter((_, index) => index !== optionIndex),
                        )
                      }
                    >
                      <X />
                    </IconButton>
                  </>
                )}
              </li>
            );
          })}
        </ol>
      )}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <label className="flex min-w-48 flex-1">
          <span className="sr-only">New option for {property.key}</span>
          <input
            value={newOption}
            placeholder="New option"
            onChange={(event) => {
              setNewOption(event.target.value);
              if (optionError)
                setOptionError(validateOption(event.target.value));
            }}
            className={cn(INPUT, "h-9")}
          />
        </label>
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Add option to ${property.key}`}
          onPress={addOption}
        >
          Add option
        </Button>
      </div>
      {optionError && (
        <p role="alert" className="mt-2 text-[12.5px] text-hot">
          {optionError}
        </p>
      )}
    </fieldset>
  );
}

function propertySummary(definition: PropertyDefinition) {
  const label = PROPERTY_TYPE_LABELS[definition.type];
  if (definition.type === "rating")
    return `${label} · ${definition.max ?? DEFAULT_RATING_MAX} stars`;
  if (
    definition.type === "select" ||
    definition.type === "multi_select" ||
    definition.type === "status"
  ) {
    const optionCount = definition.options?.length ?? 0;
    return `${label} · ${
      optionCount === 0
        ? "Open vocabulary"
        : `${optionCount} ${optionCount === 1 ? "option" : "options"}`
    }`;
  }
  if (definition.type === "relation") {
    return `${label} · ${definition.many === false ? "One page" : "Many pages"}`;
  }
  return label;
}

export function PropertyDefinitionEditor({
  property,
  index,
  count,
  renaming,
  renameError,
  onChange,
  onMove,
  onReorder,
  onHandleRef,
  onRemove,
  onRename,
  onStartRename,
  onCancelRename,
  registerFocus,
}: PropertyDefinitionEditorProps) {
  const [renameKey, setRenameKey] = useState("");
  const [editing, setEditing] = useState(false);

  const { rowRef, setHandle, onHandleKeyDown } =
    useReorderable<HTMLTableRowElement>({
      kind: "base-property",
      idKey: "propertyId",
      id: property.id,
      index,
      count,
      onMove,
      onReorder,
      onHandleRef,
    });

  function updateDefinition(definition: PropertyDefinition) {
    onChange({ ...property, definition });
  }

  const open = editing || renaming;
  const cell = "bg-raise align-middle";

  return (
    <tbody>
      <tr
        ref={(element) => {
          rowRef.current = element;
          if (!renaming) registerFocus(`properties.${property.key}`, element);
        }}
        tabIndex={-1}
        className={FOCUS_RING_NATIVE}
      >
        <td
          className={cn(
            cell,
            "rounded-tl-xl py-1.5 text-center",
            !open && "rounded-bl-xl",
          )}
        >
          <ReorderHandle
            label={property.key}
            setHandle={setHandle}
            onKeyDown={onHandleKeyDown}
          />
        </td>
        <th
          scope="row"
          className={cn(
            cell,
            "break-words py-2.5 pr-2 pl-1 text-left text-[14px] font-medium text-ink",
          )}
        >
          {property.key}
        </th>
        <td className={cn(cell, "py-2.5 pr-2")}>
          <span className="inline-block max-w-full break-words rounded-full bg-sink px-2.5 py-0.5 text-[12.5px] text-ink-2">
            {propertySummary(property.definition)}
          </span>
        </td>
        <td
          className={cn(
            cell,
            "rounded-tr-xl py-1.5 pr-1.5",
            !open && "rounded-br-xl",
          )}
        >
          <fieldset className="m-0 flex flex-wrap items-center justify-end gap-0.5 p-0">
            <legend className="sr-only">Actions for {property.key}</legend>
            <MoveButtons
              label={property.key}
              index={index}
              count={count}
              onMove={onMove}
            />
            <Button
              size="sm"
              variant={editing ? "secondary" : "ghost"}
              aria-label={
                editing
                  ? `Close editor ${property.key}`
                  : `Edit ${property.key}`
              }
              aria-expanded={editing}
              className="mx-1 text-ink"
              onPress={() => setEditing((current) => !current)}
            >
              {editing ? "Close" : "Edit"}
            </Button>
            <IconButton
              aria-label={`Rename ${property.key}`}
              onPress={() => {
                setRenameKey("");
                onStartRename(property);
              }}
            >
              <Pencil />
            </IconButton>
            <IconButton
              aria-label={`Remove ${property.key}`}
              onPress={() => onRemove(property)}
            >
              <Trash2 />
            </IconButton>
          </fieldset>
        </td>
      </tr>

      {open && (
        <tr>
          {/* The table spaces rows 6px apart; the before: strip bridges
              that gap so a row and its editor read as one raise surface. */}
          <td
            colSpan={4}
            className="relative rounded-b-xl bg-raise px-4 pt-1 pb-5 before:absolute before:inset-x-0 before:-top-1.5 before:h-1.5 before:bg-raise sm:pr-[22px] sm:pl-9"
          >
            <div className="flex flex-col gap-5">
              {renaming && (
                <div className="rounded-xl bg-sink p-3">
                  <label className="flex flex-col gap-1.5 text-[12.5px] text-mute">
                    New key for {property.key}
                    <input
                      ref={(element) =>
                        registerFocus(`properties.${property.key}`, element)
                      }
                      value={renameKey}
                      aria-invalid={renameError ? true : undefined}
                      aria-describedby={
                        renameError ? `${property.id}-rename-error` : undefined
                      }
                      onChange={(event) => setRenameKey(event.target.value)}
                      className={cn(INPUT, "bg-raise")}
                    />
                  </label>
                  {renameError && (
                    <p
                      id={`${property.id}-rename-error`}
                      role="alert"
                      className="mt-2 text-[12.5px] text-hot"
                    >
                      {renameError}
                    </p>
                  )}
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="primary"
                      onPress={() => onRename(property, renameKey)}
                    >
                      Review rename {property.key}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onPress={() => onCancelRename(property)}
                    >
                      Cancel rename
                    </Button>
                  </div>
                </div>
              )}

              {editing && (
                <div className="grid gap-5 sm:grid-cols-[minmax(0,13.75rem)_minmax(0,1fr)] sm:gap-8">
                  <div className="flex min-w-0 flex-col gap-4">
                    <Select
                      label={`Type for ${property.key}`}
                      value={property.definition.type}
                      onChange={(key) => {
                        if (key == null) return;
                        const type = String(key) as PropertyType;
                        if (!PROPERTY_TYPES.includes(type)) return;
                        onChange(changePropertyType(property, type));
                      }}
                    >
                      {PROPERTY_TYPES.map((type) => (
                        <SelectItem key={type} id={type}>
                          {PROPERTY_TYPE_LABELS[type]}
                        </SelectItem>
                      ))}
                    </Select>

                    {property.definition.type === "relation" && (
                      <div>
                        <Select
                          id={`${property.id}-cardinality`}
                          label={`Cardinality for ${property.key}`}
                          value={
                            property.definition.many === false ? "one" : "many"
                          }
                          onChange={(key) => {
                            if (key !== "one" && key !== "many") return;
                            updateDefinition({
                              ...property.definition,
                              type: "relation",
                              many: key === "many",
                            });
                          }}
                        >
                          <SelectItem id="one">One page</SelectItem>
                          <SelectItem id="many">Many pages</SelectItem>
                        </Select>
                        <p className="mt-1.5 text-[12.5px] leading-normal text-mute">
                          Cardinality is advisory: existing page values are
                          diagnosed, not rewritten.
                        </p>
                      </div>
                    )}
                    {property.definition.type === "rating" && (
                      <label className="text-sm text-mute">
                        Maximum stars for {property.key}
                        <input
                          type="number"
                          min={1}
                          max={RATING_LIMIT}
                          step={1}
                          className={INPUT}
                          placeholder={String(DEFAULT_RATING_MAX)}
                          value={property.definition.max ?? ""}
                          onChange={(event) =>
                            updateDefinition({
                              ...property.definition,
                              max:
                                event.target.value === ""
                                  ? undefined
                                  : Number(event.target.value),
                            })
                          }
                        />
                      </label>
                    )}
                  </div>

                  {(property.definition.type === "select" ||
                    property.definition.type === "status" ||
                    property.definition.type === "multi_select") && (
                    <OptionEditor property={property} onChange={onChange} />
                  )}
                  <div className="grid gap-4 sm:col-span-2">
                    <label className="text-sm text-mute">
                      Description for {property.key}
                      <input
                        value={property.definition.description ?? ""}
                        className={INPUT}
                        onChange={(event) =>
                          updateDefinition({
                            ...property.definition,
                            description: event.target.value || undefined,
                          })
                        }
                      />
                    </label>
                    <div className="text-sm text-mute">
                      <span>Default for {property.key}</span>
                      <EditableCell
                        value={
                          typeof property.definition.default === "string" ||
                          typeof property.definition.default === "number" ||
                          typeof property.definition.default === "boolean" ||
                          (Array.isArray(property.definition.default) &&
                            property.definition.default.every(
                              (value) => typeof value === "string",
                            ))
                            ? property.definition.default
                            : null
                        }
                        definition={property.definition}
                        ariaLabel={`Default for ${property.key}`}
                        commitOnBlur
                        onCommit={(value) =>
                          updateDefinition({
                            ...property.definition,
                            default: value === null ? undefined : value,
                          })
                        }
                      />
                      {property.definition.default != null && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() =>
                            updateDefinition({
                              ...property.definition,
                              default: undefined,
                            })
                          }
                        >
                          Clear default
                        </Button>
                      )}
                      <p>
                        Creation prefill only. Existing pages are unchanged.
                        Type changes retain defaults and template values for
                        review; incompatible values must be corrected before
                        saving.
                      </p>
                    </div>
                    {(property.definition.type === "number" ||
                      property.definition.format != null ||
                      property.definition.display != null ||
                      property.definition.currency != null ||
                      property.definition.target != null) && (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Select
                          label={`Number format for ${property.key}`}
                          value={property.definition.format ?? "plain"}
                          onChange={(key) => {
                            if (
                              key === "plain" ||
                              key === "integer" ||
                              key === "decimal" ||
                              key === "percent" ||
                              key === "currency"
                            )
                              updateDefinition({
                                ...property.definition,
                                format: key,
                              });
                          }}
                        >
                          <SelectItem id="plain">Plain</SelectItem>
                          <SelectItem id="integer">Integer</SelectItem>
                          <SelectItem id="decimal">Decimal</SelectItem>
                          <SelectItem id="percent">
                            Percent (0.25 → 25%)
                          </SelectItem>
                          <SelectItem id="currency">Currency</SelectItem>
                        </Select>
                        <label className="text-sm text-mute">
                          Currency for {property.key}
                          <input
                            className={INPUT}
                            placeholder="USD"
                            value={property.definition.currency ?? ""}
                            onChange={(event) =>
                              updateDefinition({
                                ...property.definition,
                                currency:
                                  event.target.value.toUpperCase() || undefined,
                              })
                            }
                          />
                        </label>
                        <Select
                          label={`Number display for ${property.key}`}
                          value={property.definition.display ?? "number"}
                          onChange={(key) => {
                            if (
                              key === "number" ||
                              key === "bar" ||
                              key === "ring"
                            )
                              updateDefinition({
                                ...property.definition,
                                display: key,
                              });
                          }}
                        >
                          <SelectItem id="number">Number</SelectItem>
                          <SelectItem id="bar">Progress bar</SelectItem>
                          <SelectItem id="ring">Progress ring</SelectItem>
                        </Select>
                        <label className="text-sm text-mute">
                          Progress target for {property.key}
                          <input
                            className={INPUT}
                            type="number"
                            min="0"
                            step="any"
                            placeholder="100"
                            value={property.definition.target ?? ""}
                            onChange={(event) =>
                              updateDefinition({
                                ...property.definition,
                                target:
                                  event.target.value === ""
                                    ? undefined
                                    : Number(event.target.value),
                              })
                            }
                          />
                        </label>
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() => {
                            const {
                              format: _format,
                              currency: _currency,
                              display: _display,
                              target: _target,
                              ...definition
                            } = property.definition;
                            updateDefinition(definition);
                          }}
                        >
                          Clear number presentation
                        </Button>
                      </div>
                    )}
                    {property.definition.type !== "rating" &&
                      property.definition.max != null && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() =>
                            updateDefinition({
                              ...property.definition,
                              max: undefined,
                            })
                          }
                        >
                          Clear rating maximum
                        </Button>
                      )}
                    {(property.definition.type === "select" ||
                      property.definition.type === "multi_select") &&
                      property.definition.options?.some(
                        (option) => typeof option !== "string",
                      ) && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() =>
                            updateDefinition({
                              ...property.definition,
                              options: orderedOptions(property.definition),
                            })
                          }
                        >
                          Remove lifecycle groups
                        </Button>
                      )}
                    {property.definition.type !== "select" &&
                      property.definition.type !== "status" &&
                      property.definition.type !== "multi_select" &&
                      property.definition.options != null && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() =>
                            updateDefinition({
                              ...property.definition,
                              options: undefined,
                            })
                          }
                        >
                          Clear incompatible options
                        </Button>
                      )}
                    {property.definition.type !== "relation" &&
                      property.definition.many != null && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onPress={() =>
                            updateDefinition({
                              ...property.definition,
                              many: undefined,
                            })
                          }
                        >
                          Clear incompatible cardinality
                        </Button>
                      )}
                  </div>
                </div>
              )}
            </div>
          </td>
        </tr>
      )}
    </tbody>
  );
}
