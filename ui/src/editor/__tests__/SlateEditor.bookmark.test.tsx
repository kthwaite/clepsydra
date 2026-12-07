import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { Editor, Transforms } from "slate";
import { beforeAll, expect, it, vi } from "vitest";
import { markdownToSlate, slateToMarkdown } from "#/editor/convert";
import { SlateEditor } from "#/editor/SlateEditor";
import type { CustomEditor } from "#/editor/types";

vi.mock("#/hooks/useOpenTab", () => ({ useOpenTab: () => vi.fn() }));
vi.hoisted(() => {
  Object.defineProperty(InputEvent.prototype, "getTargetRanges", {
    configurable: true,
    value: () => {
      const selection = window.getSelection();
      return selection?.rangeCount ? [selection.getRangeAt(0)] : [];
    },
  });
});
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, "isContentEditable", {
    configurable: true,
    get(this: HTMLElement) {
      return this.closest("[contenteditable]")?.getAttribute("contenteditable") === "true";
    },
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value: () => new DOMRect() });
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => Object.assign([], { item: () => null }) });
});

function mount(source: string, readOnly = false) {
  const ref = createRef<CustomEditor>();
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <SlateEditor editorRef={ref} initialValue={markdownToSlate(source)} onChange={() => {}} onSaveNow={() => {}} readOnly={readOnly} />
    </QueryClientProvider>,
  );
  if (!ref.current) throw new Error("Editor did not mount");
  return { ...view, editor: ref.current };
}

it("inserts from slash, edits a URL without losing annotations, and reloads in read-only mode", async () => {
  const user = userEvent.setup();
  const view = mount("");
  const editable = screen.getByRole("textbox");
  await user.click(editable);
  act(() => Transforms.select(view.editor, Editor.start(view.editor, [])));
  await user.type(editable, "/bookmark");
  fireEvent.mouseDown(await screen.findByRole("option", { name: /Bookmark/ }));
  const input = await screen.findByRole("textbox", { name: "Bookmark URL" });
  await user.type(input, "javascript:alert(1)");
  expect(screen.getByRole("button", { name: "Save URL" })).toBeDisabled();
  expect(screen.queryByRole("link")).toBeNull();
  await user.clear(input);
  await user.type(input, "https://example.org/first");
  await user.click(screen.getByRole("button", { name: "Save URL" }));
  expect(screen.getByRole("link", { name: "https://example.org/first" })).toHaveAttribute("href", "https://example.org/first");
  act(() => {
    editable.focus();
    Transforms.select(view.editor, Editor.end(view.editor, []));
  });
  await user.keyboard("First note.{Enter}Second note.");
  await user.click(screen.getByRole("button", { name: "Edit URL" }));
  const editing = screen.getByRole("textbox", { name: "Bookmark URL" });
  await user.clear(editing);
  await user.type(editing, "https://example.org/revised");
  await user.click(screen.getByRole("button", { name: "Save URL" }));
  const saved = slateToMarkdown(view.editor.children);
  expect(saved).toBe("```bookmark\nhttps://example.org/revised\n```\n\nFirst note.\n\nSecond note.\n");
  view.unmount();
  mount(saved, true);
  expect(screen.getByRole("link", { name: "https://example.org/revised" })).toBeVisible();
  expect(screen.getByText("Second note.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Edit URL" })).toBeNull();
});

it("configures an inscribed blank bookmark and leaves the caret on its annotation", async () => {
  const user = userEvent.setup();
  const view = mount("```bookmark\n```\n");
  await user.click(screen.getByRole("button", { name: "Add URL" }));
  const input = screen.getByRole("textbox", { name: "Bookmark URL" });
  await user.click(input);
  await user.paste("https://example.org/path\nsecond");
  expect(screen.getByRole("button", { name: "Save URL" })).toBeDisabled();
  await user.clear(input);
  await user.type(screen.getByRole("textbox", { name: "Bookmark URL" }), "http://example.org");
  await user.click(screen.getByRole("button", { name: "Save URL" }));
  await user.keyboard("Margin note.");
  expect(slateToMarkdown(view.editor.children)).toBe("```bookmark\nhttp://example.org\n```\n\nMargin note.\n");
});

it("never activates a malformed fence as a readonly link", () => {
  mount("```bookmark\nhttps://reader:token@example.org\n```\n", true);
  expect(screen.getByText(/reader:token/)).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();
});

it("keeps a slash-inserted bookmark and its annotation inside a task item", async () => {
  const user = userEvent.setup();
  const view = mount("* [ ]\n");
  const editable = screen.getByRole("textbox");
  await user.click(editable);
  act(() => Transforms.select(view.editor, Editor.end(view.editor, [])));
  await user.keyboard("/bookmark");
  fireEvent.mouseDown(await screen.findByRole("option", { name: /Bookmark/ }));
  const input = await screen.findByRole("textbox", { name: "Bookmark URL" });
  await user.type(input, "https://example.org/tasks");
  await user.click(screen.getByRole("button", { name: "Save URL" }));
  await user.keyboard("Task annotation.");
  const saved = slateToMarkdown(view.editor.children);
  expect(saved).toContain("  ```bookmark\n  https://example.org/tasks\n  ```");
  expect(saved).toContain("\n  Task annotation.");
  expect(slateToMarkdown(markdownToSlate(saved))).toBe(saved);
});
