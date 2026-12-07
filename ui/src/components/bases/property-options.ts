import type { PropertyDefinition } from "#/api/bases";

type PropertyOption = NonNullable<PropertyDefinition["options"]>[number];
export type StatusGroup = Exclude<PropertyOption, string>["group"];

export const STATUS_GROUP_LABELS = {
  todo: "To do",
  in_progress: "In progress",
  complete: "Complete",
} satisfies Record<StatusGroup, string>;

export function optionValue(option: PropertyOption): string {
  return typeof option === "string" ? option : option.value;
}

export function orderedOptions(definition: PropertyDefinition): string[] {
  return definition.options?.map(optionValue) ?? [];
}

export function appendOption(
  definition: PropertyDefinition,
  value: string,
  group: StatusGroup = "todo",
): PropertyDefinition {
  const option = definition.type === "status" ? { value, group } : value;
  return { ...definition, options: [...(definition.options ?? []), option] };
}
