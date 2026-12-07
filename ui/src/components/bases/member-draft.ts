import type {
  BaseDetailResponse,
  BaseMemberCapability,
  BaseMemberImplication,
  PropertyDefinition,
} from "#/api/bases";
import type { CellValue } from "./cells/types";
import { asciiCaseFold } from "./local-validation";
import { effectiveProperties } from "./property-schema";

const CREATABLE_SYSTEM: Record<
  Exclude<DraftFieldKind, "title" | "property">,
  true
> = {
  kind: true,
  project: true,
  tags: true,
  aliases: true,
};
const READ_ONLY_SYSTEM: Record<string, true> = {
  id: true,
  path: true,
  created_at: true,
  updated_at: true,
  journal_date: true,
  word_count: true,
};

export type DraftFieldKind =
  | "title"
  | "kind"
  | "project"
  | "tags"
  | "aliases"
  | "property";

export interface BaseMemberDraftField {
  key: string;
  kind: DraftFieldKind;
  definition?: PropertyDefinition;
  membership: boolean;
  viewOnly: boolean;
  embedOnly: boolean;
  /** What the Base, view and embed predicates force here, as the server
   * derived it: a fixed value to prefill, or the set to choose from. */
  implied?: BaseMemberImplication;
}

export interface BaseMemberDraftValue {
  title: string;
  template?: string;
  body?: string;
  fields: Record<string, CellValue>;
}

export const SYSTEM_FIELDS: Record<string, true> = {
  title: true,
  ...CREATABLE_SYSTEM,
  ...READ_ONLY_SYSTEM,
};

interface ResolvedDraftField {
  identity: string;
  key: string;
  bare: string;
  source: "system" | "property";
}

function resolveDraftField(
  rawField: string,
  properties: ReadonlyMap<string, PropertyDefinition>,
): ResolvedDraftField | undefined {
  if (rawField.startsWith("prop.")) {
    const bare = rawField.slice(5);
    if (!properties.has(bare)) return undefined;
    return {
      identity: `property:${bare}`,
      key: Object.hasOwn(SYSTEM_FIELDS, bare) ? `prop.${bare}` : bare,
      bare,
      source: "property",
    };
  }

  const bare = rawField.startsWith("sys.") ? rawField.slice(4) : rawField;
  if (Object.hasOwn(SYSTEM_FIELDS, bare)) {
    return {
      identity: `system:${bare}`,
      key: bare,
      bare,
      source: "system",
    };
  }
  if (!properties.has(bare)) return undefined;
  return {
    identity: `property:${bare}`,
    key: bare,
    bare,
    source: "property",
  };
}

function isCreatableSystemField(
  field: string,
): field is Exclude<DraftFieldKind, "title" | "property"> {
  return Object.hasOwn(CREATABLE_SYSTEM, field);
}

export function composeMemberDraftFields(
  definition: BaseDetailResponse,
  viewName: string,
  capability: BaseMemberCapability,
): BaseMemberDraftField[] {
  const view = definition.views?.find(
    (candidate) => asciiCaseFold(candidate.name) === asciiCaseFold(viewName),
  );
  const properties = new Map(
    effectiveProperties(definition.properties ?? []).map(
      ({ key, definition }) => [key, definition],
    ),
  );
  const ordered = [
    "title",
    ...(view?.columns ?? []),
    ...(view?.layout === "board" && view.group_by ? [view.group_by] : []),
    ...capability.fields.map((item) => item.field),
    ...(definition.properties ?? [])
      .filter(({ definition }) => definition.default != null)
      .map(({ key }) => `prop.${key}`),
    ...(definition.templates ?? []).flatMap((template) =>
      Object.keys(template.fields ?? {}),
    ),
    ...Array.from(
      (definition.title_template ?? "").matchAll(/\{([^{}]*)\}/g),
      (match) => match[1].trim(),
    ),
  ];
  const requirements = new Map<
    string,
    {
      membership: boolean;
      viewOnly: boolean;
      embedOnly: boolean;
      implied?: BaseMemberImplication;
    }
  >();
  for (const requirement of capability.fields) {
    const resolved = resolveDraftField(requirement.field, properties);
    if (!resolved) continue;
    const current = requirements.get(resolved.identity);
    requirements.set(resolved.identity, {
      membership: (current?.membership ?? false) || requirement.membership,
      viewOnly: (current?.viewOnly ?? false) || requirement.view,
      embedOnly: (current?.embedOnly ?? false) || requirement.embed,
      // The server already intersected every predicate on this field.
      ...(requirement.implied == null
        ? current?.implied === undefined
          ? {}
          : { implied: current.implied }
        : { implied: requirement.implied }),
    });
  }

  const seen = new Set<string>();
  const fields: BaseMemberDraftField[] = [];
  for (const rawField of ordered) {
    const resolved = resolveDraftField(rawField, properties);
    if (!resolved || seen.has(resolved.identity)) continue;
    seen.add(resolved.identity);

    const labels = requirements.get(resolved.identity) ?? {
      membership: false,
      viewOnly: false,
      embedOnly: false,
    };
    if (resolved.source === "system") {
      if (Object.hasOwn(READ_ONLY_SYSTEM, resolved.bare)) continue;
      if (resolved.bare === "title") {
        fields.push({ key: resolved.key, kind: "title", ...labels });
      } else if (isCreatableSystemField(resolved.bare)) {
        fields.push({ key: resolved.key, kind: resolved.bare, ...labels });
      }
      continue;
    }

    fields.push({
      key: resolved.key,
      kind: "property",
      definition: properties.get(resolved.bare),
      ...labels,
    });
  }
  return fields;
}

const MULTI_VALUED: Record<string, true> = { tags: true, aliases: true };

/** A forced value the author should see prefilled. A choice is left unset:
 * the Base narrows it, but the author still picks. */
function prefill(field: BaseMemberDraftField): CellValue | undefined {
  if (field.implied?.kind !== "fixed") return undefined;
  const { value } = field.implied;
  if (Object.hasOwn(MULTI_VALUED, field.kind)) {
    return typeof value === "string" ? [value] : undefined;
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  return undefined;
}

export function initialMemberDraft(
  fields: readonly BaseMemberDraftField[],
  template?: NonNullable<BaseDetailResponse["templates"]>[number],
  group?: { key: string; value: CellValue },
): BaseMemberDraftValue {
  const values: Record<string, CellValue> = {};
  let title = "";
  for (const field of fields) {
    if (field.kind === "kind") values[field.key] = "NOTE";
    if (field.kind === "tags" || field.kind === "aliases") {
      values[field.key] = [];
    }
    const templateKey =
      field.kind === "property"
        ? Object.hasOwn(
            template?.fields ?? {},
            `prop.${field.key.replace(/^prop\./, "")}`,
          )
          ? `prop.${field.key.replace(/^prop\./, "")}`
          : field.key
        : Object.hasOwn(template?.fields ?? {}, `sys.${field.key}`)
          ? `sys.${field.key}`
          : field.key;
    const candidate =
      prefill(field) ??
      (group?.key === field.key
        ? group.value
        : (template?.fields?.[templateKey] ?? field.definition?.default));
    if (candidate === null && group?.key === field.key)
      values[field.key] = null;
    if (
      candidate !== undefined &&
      candidate !== null &&
      (typeof candidate === "string" ||
        typeof candidate === "number" ||
        typeof candidate === "boolean" ||
        (Array.isArray(candidate) &&
          candidate.every((item) => typeof item === "string")))
    ) {
      if (field.kind === "title") title = String(candidate);
      else values[field.key] = structuredClone(candidate);
    }
  }
  return {
    title,
    fields: values,
    ...(template
      ? {
          template: template.name,
          ...(template.body == null ? {} : { body: template.body }),
        }
      : {}),
  };
}
