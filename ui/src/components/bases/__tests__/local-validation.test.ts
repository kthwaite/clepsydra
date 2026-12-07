import { describe, expect, it } from "vitest";
import type { BaseDraft } from "#/components/bases/definition-model";
import {
  presentationFieldIdentity,
  validateBaseDraftStructure,
} from "#/components/bases/local-validation";

function draft(overrides: Partial<BaseDraft> = {}): BaseDraft {
  return {
    name: "Reading Log",
    properties: [],
    preview: [],
    views: [
      {
        id: "all",
        name: "All",
        layout: "table",
        sort: [],
        aggregates: [],
        labels: {},
        columns: ["title"],
      },
    ],
    ...overrides,
  };
}

describe("validateBaseDraftStructure", () => {
  it("distinguishes rating limits from stored ratings and checks grouped status defaults by name", () => {
    const value = draft({
      properties: [
        {
          id: "a",
          key: "score",
          definition: { type: "rating", max: 3, default: 4 },
        },
        { id: "b", key: "stars", definition: { type: "rating", max: 12 } },
        {
          id: "c",
          key: "phase",
          definition: {
            type: "status",
            options: [{ value: "Filed", group: "complete" }],
            default: "Filed",
          },
        },
      ],
      templates: [
        { name: "New", id: "t", fields: { score: 1.5, phase: "complete" } },
      ],
    });
    expect(
      validateBaseDraftStructure("books", value).map(({ path }) => path),
    ).toEqual([
      "properties.score.default",
      "properties.stars.max",
      "templates[0].fields.score",
      "templates[0].fields.phase",
    ]);
  });

  it("reports retained incompatible defaults, presentation, and template values after a type change", () => {
    const value = draft({
      properties: [
        {
          id: "score",
          key: "score",
          definition: {
            type: "bool",
            default: 3,
            format: "currency",
            currency: "ZZZ",
          },
        },
      ],
      templates: [
        { id: "one", name: "Example", fields: { score: 5 } },
        { id: "two", name: "Example", fields: { missing: true } },
      ],
    });
    const diagnostics = validateBaseDraftStructure("books", value);
    expect(diagnostics.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
        "properties.score.default",
        "properties.score.format",
        "properties.score.currency",
        "templates[0].fields.score",
        "templates[1].name",
        "templates[1].fields.missing",
      ]),
    );
    expect(value.properties[0].definition.default).toBe(3);
    expect(value.templates?.[0].fields.score).toBe(5);
  });

  it("locates incomplete nested rules without rejecting zero, false, or valueless operators", () => {
    const diagnostics = validateBaseDraftStructure(
      "meetings",
      draft({
        filter: {
          all: [
            { field: "word_count", op: "eq", value: 0 },
            { field: "done", op: "eq", value: false },
            { field: "tags", op: "is_empty" },
            { not: { field: "attendees", op: "links_to", value: "" } },
          ],
        },
        views: [
          {
            ...draft().views[0],
            filter: { any: [{ field: "kind", op: "in", value: [] }] },
          },
        ],
      }),
    );
    expect(diagnostics.map(({ path }) => path)).toEqual([
      "filter.all[3].not.value",
      "views[0].filter.any[0].value",
    ]);
  });

  it("reports exact paths for empty base and view names", () => {
    const diagnostics = validateBaseDraftStructure(
      "reading-log",
      draft({
        name: "  ",
        views: [
          {
            ...draft().views[0],
            name: "\t",
          },
        ],
      }),
    );

    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ severity: "error", path: "name" }),
        expect.objectContaining({ severity: "error", path: "views[0].name" }),
      ]),
    );
  });

  it("reports every ASCII-case-insensitive duplicate view name", () => {
    const diagnostics = validateBaseDraftStructure(
      "reading-log",
      draft({
        views: [
          { ...draft().views[0], id: "one", name: "All" },
          { ...draft().views[0], id: "two", name: "aLL" },
        ],
      }),
    );

    expect(diagnostics.map((diagnostic) => diagnostic.path)).toEqual([
      "views[0].name",
      "views[1].name",
    ]);
  });

  it("requires a group field for a board", () => {
    const diagnostics = validateBaseDraftStructure(
      "reading-log",
      draft({
        views: [
          {
            ...draft().views[0],
            layout: "board",
          },
        ],
      }),
    );

    expect(diagnostics).toEqual([
      expect.objectContaining({
        severity: "error",
        path: "views[0].group_by",
      }),
    ]);
  });
  it.each(["multi_select", "relation"] as const)(
    "reports an unsupported %s sort at the exact field path",
    (type) => {
      const diagnostics = validateBaseDraftStructure(
        "reading-log",
        draft({
          properties: [
            {
              id: "status",
              key: "status",
              definition: { type },
            },
          ],
          views: [
            {
              ...draft().views[0],
              sort: [{ field: "status", dir: "asc" }],
            },
          ],
        }),
      );

      expect(diagnostics).toEqual([
        expect.objectContaining({
          severity: "error",
          path: "views[0].sort[0].field",
          message: expect.stringContaining("status"),
        }),
      ]);
    },
  );

  it("reports empty presentation labels at exact editor paths", () => {
    const diagnostics = validateBaseDraftStructure(
      "reading-log",
      draft({
        preview: [{ id: "preview-body", field: "body", label: "  " }],
        views: [
          {
            ...draft().views[0],
            labels: { body: "\t" },
          },
        ],
      }),
    );

    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "error",
          path: "preview[0].label",
        }),
        expect.objectContaining({
          severity: "error",
          path: "views[0].labels.body",
        }),
      ]),
    );
  });

  it.each(["", " \t"])(
    "rejects blank preview field %j at the exact field path",
    (field) => {
      const diagnostics = validateBaseDraftStructure(
        "reading-log",
        draft({ preview: [{ id: "blank", field }] }),
      );

      expect(diagnostics).toEqual([
        {
          slug: "reading-log",
          severity: "error",
          path: "preview[0].field",
          message: "Preview field must not be empty.",
        },
      ]);
    },
  );

  it("reports duplicate canonical preview identities at the repeated field", () => {
    const diagnostics = validateBaseDraftStructure(
      "reading-log",
      draft({
        properties: [
          {
            id: "title-property",
            key: "title",
            definition: { type: "text" },
          },
        ],
        preview: [
          { id: "title", field: "title" },
          { id: "system-title", field: "sys.title" },
          { id: "property-title", field: "prop.title" },
          { id: "body", field: "body" },
          { id: "qualified-body", field: "sys.body" },
        ],
      }),
    );

    expect(
      diagnostics
        .filter((diagnostic) => diagnostic.message.includes("Duplicate"))
        .map((diagnostic) => diagnostic.path),
    ).toEqual(["preview[1].field", "preview[4].field"]);
  });

  it("warns for unknown presentation references at exact paths", () => {
    const diagnostics = validateBaseDraftStructure(
      "reading-log",
      draft({
        preview: [
          { id: "missing", field: "missing" },
          { id: "missing-system", field: "sys.also_missing" },
        ],
        views: [
          {
            ...draft().views[0],
            labels: {
              missing: "Missing",
              "sys.also_missing": "Missing system",
            },
          },
        ],
      }),
    );

    expect(diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          severity: "warning",
          path: "preview[0].field",
        }),
        expect.objectContaining({
          severity: "warning",
          path: "preview[1].field",
        }),
        expect.objectContaining({
          severity: "warning",
          path: "views[0].labels.missing",
        }),
        expect.objectContaining({
          severity: "warning",
          path: "views[0].labels.sys.also_missing",
        }),
      ]),
    );
  });

  it("resolves bare sys grammar and explicitly qualified sys-prefixed properties", () => {
    expect(presentationFieldIdentity("sys.title")).toBe("system:title");
    expect(presentationFieldIdentity("sys.custom")).toBeUndefined();
    expect(presentationFieldIdentity("prop.sys.title")).toBe(
      "property:sys.title",
    );
    expect(presentationFieldIdentity("prop.sys.custom")).toBe(
      "property:sys.custom",
    );
  });

  it("accepts body and qualified shadow presentation references", () => {
    const diagnostics = validateBaseDraftStructure(
      "reading-log",
      draft({
        properties: [
          {
            id: "title-property",
            key: "title",
            definition: { type: "text" },
          },
          {
            id: "prefixed-property",
            key: "prop.title",
            definition: { type: "text" },
          },
          {
            id: "system-prefixed-title-property",
            key: "sys.title",
            definition: { type: "text" },
          },
          {
            id: "system-prefixed-custom-property",
            key: "sys.custom",
            definition: { type: "text" },
          },
        ],
        preview: [
          { id: "body", field: "body" },
          { id: "system-title", field: "sys.title" },
          { id: "property-title", field: "prop.title" },
          { id: "prefixed-property", field: "prop.prop.title" },
          { id: "system-prefixed-title", field: "prop.sys.title" },
          { id: "system-prefixed-custom", field: "prop.sys.custom" },
        ],
        views: [
          {
            ...draft().views[0],
            labels: {
              body: "Excerpt",
              "sys.title": "System title",
              "prop.title": "Custom title",
              "prop.prop.title": "Prefixed title",
              "prop.sys.title": "Custom system-like title",
              "prop.sys.custom": "Custom system-like field",
            },
          },
        ],
      }),
    );

    expect(diagnostics).toEqual([]);
  });
});
