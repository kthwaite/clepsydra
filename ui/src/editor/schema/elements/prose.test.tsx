import { render, screen } from "@testing-library/react";
import { createEditor, type Descendant } from "slate";
import { withHistory } from "slate-history";
import { Editable, Slate, withReact } from "slate-react";
import { describe, expect, it } from "vitest";
import { markdownToSlate } from "#/editor/convert";
import { renderElement } from "#/editor/elements/renderElement";
import { renderLeaf } from "#/editor/elements/renderLeaf";
import { withSchema } from "#/editor/schema/withSchema";

function renderMarkdown(markdown: string) {
  const editor = withReact(withHistory(withSchema(createEditor())));
  const value = markdownToSlate(markdown) as Descendant[];
  return render(
    <Slate editor={editor} initialValue={value}>
      <Editable
        renderElement={renderElement}
        renderLeaf={renderLeaf}
        readOnly
      />
    </Slate>,
  );
}

describe("Folio prose", () => {
  it("preserves heading levels and quote contents for reading and copying", () => {
    const { container } = renderMarkdown(
      "# Title\n\n## Section\n\n> The water flows evenly.",
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Title" }),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { level: 2, name: "Section" }),
    ).toBeVisible();
    expect(container.querySelector("blockquote")?.textContent).toBe(
      "The water flows evenly.",
    );
  });
});
