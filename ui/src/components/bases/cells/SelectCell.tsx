import { Select, SelectItem } from "#/components/ui/select";
import { optionValue, STATUS_GROUP_LABELS } from "../property-options";
import { TextCell } from "./TextCell";
import { type CellEditorProps, commitSelection, tabCommit } from "./types";

export function SelectCell(props: CellEditorProps) {
  const {
    value,
    definition,
    onCommit,
    onCommitNext,
    onCommitPrevious,
    onCancel,
    ariaLabel,
    ariaDescribedBy,
  } = props;
  const current = typeof value === "string" ? value : "";
  const options = definition.options ?? [];
  if (definition.type === "status" && options.length === 0)
    return <TextCell {...props} ariaLabel={ariaLabel ?? "Edit status"} />;
  const choices = [
    { id: "unset", value: null, label: "—" },
    ...options.map((option, index) => ({
      id: `option-${index}`,
      value: optionValue(option),
      label:
        typeof option === "string"
          ? option
          : `${option.value} · ${STATUS_GROUP_LABELS[option.group]}`,
    })),
  ];
  if (current !== "" && !choices.some((choice) => choice.value === current)) {
    choices.push({ id: "current", value: current, label: current });
  }
  const selectedKey =
    current === ""
      ? "unset"
      : (choices.find((choice) => choice.value === current)?.id ?? "unset");

  return (
    <div
      onKeyDownCapture={(event) => {
        const tabSubmit = tabCommit(event, {
          onCommitNext,
          onCommitPrevious,
        });
        if (tabSubmit) {
          event.preventDefault();
          event.stopPropagation();
          commitSelection(tabSubmit, current || null, definition.type);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
    >
      <Select
        autoFocus
        aria-label={ariaLabel ?? `Edit ${definition.type}`}
        aria-describedby={ariaDescribedBy}
        value={selectedKey}
        onChange={(key) => {
          const next = choices.find((choice) => choice.id === key)?.value;
          commitSelection(onCommit, next || null, definition.type);
        }}
        onBlur={onCancel}
      >
        {choices.map((choice) => (
          <SelectItem key={choice.id} id={choice.id}>
            {choice.label}
          </SelectItem>
        ))}
      </Select>
    </div>
  );
}
