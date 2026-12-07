import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BlockResponse } from "#/api/blocks";
import { MarkdownRenderer } from "#/components/MarkdownRenderer";
import { useUiStore } from "#/store/ui";

const { openTabMock, useBlockMock, lookupMock, resolveMock } = vi.hoisted(
  () => ({
    openTabMock: vi.fn(),
    useBlockMock: vi.fn(),
    lookupMock: vi.fn<(target: string) => string | null>(),
    resolveMock: vi.fn(),
  }),
);

vi.mock("#/editor/wikilinkResolution", () => ({
  useWikilinkResolution: () => ({
    lookup: lookupMock,
    refetchAndLookup: vi.fn(),
  }),
}));

vi.mock("#/editor/useResolveWikilinkTarget", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useResolveWikilinkTarget: () => ({ resolve: resolveMock }),
}));

vi.mock("#/api/blocks", async () => {
  const actual = await vi.importActual("#/api/blocks");
  return { ...actual, useBlock: useBlockMock };
});

vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: vi.fn(),
    render: vi.fn().mockResolvedValue({ svg: "<svg></svg>" }),
  },
}));

vi.mock("#/hooks/useOpenTab", () => ({
  useOpenTab: () => openTabMock,
}));

function mockBlock(blockId: string, content: string) {
  const block: BlockResponse = {
    block_id: blockId,
    block_type: "paragraph",
    content,
    page_path: "source.md",
    page_title: "Source",
    span_start: 0,
    span_end: content.length,
    properties: {},
  };
  useBlockMock.mockReturnValue({
    data: block,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  });
}

function blockFetches(): string[] {
  return useBlockMock.mock.calls.map(([blockId]) => blockId);
}

beforeEach(() => {
  openTabMock.mockReset();
  useBlockMock.mockReset();
  lookupMock.mockReset();
  lookupMock.mockReturnValue(null);
  resolveMock.mockReset();
  useUiStore.setState({ dictionaryDialog: null });
});

afterEach(() => {
  useUiStore.setState({ dictionaryDialog: null });
});

describe("MarkdownRenderer", () => {
  it("preserves a heading and encoded filename in custom page navigation", async () => {
    const user = userEvent.setup();
    const onOpenPage = vi.fn();
    render(
      <MarkdownRenderer
        content="[Section](/pages/notes%2Fa%23b.md#R%C3%A9sum%C3%A9)"
        onOpenPage={onOpenPage}
      />,
    );
    await user.click(screen.getByRole("link", { name: "Section" }));
    expect(onOpenPage).toHaveBeenCalledWith("notes/a#b.md", undefined, {
      heading: "Résumé",
    });
  });

  it("renders snapshot prose and links while keeping nested embeds and HTML inert", async () => {
    lookupMock.mockImplementation((target) =>
      target === "source" ? "notes/source.md" : null,
    );
    const user = userEvent.setup();
    const { container } = render(
      <MarkdownRenderer
        restricted
        content={
          '# Saved tasting\n\nA **complete** note and [[source|Source]].\n\n```base\nbase = "recursive"\nview = "All"\n```\n\n((abc123DEF0))\n\n<button>Execute</button>'
        }
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Saved tasting" }),
    ).toBeVisible();
    expect(container.querySelector("strong")).toHaveTextContent("complete");
    expect(container.querySelector("pre")).toHaveTextContent(
      'base = "recursive"',
    );
    expect(screen.queryByRole("button", { name: "Execute" })).toBeNull();
    expect(useBlockMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("link", { name: "Source" }));
    expect(openTabMock).toHaveBeenCalledWith(
      "page",
      "notes/source.md",
      "source",
    );
  });

  it("keeps a wikilink's raw target instead of slugifying it", async () => {
    lookupMock.mockImplementation((target) =>
      target === "Target Page" ? "notes/target.md" : null,
    );
    const user = userEvent.setup();
    render(<MarkdownRenderer content="See [[Target Page]]." />);

    const link = screen.getByRole("link", { name: "Target Page" });
    expect(link).toHaveAttribute("href", "/pages/notes%2Ftarget.md");
    expect(link).not.toHaveAttribute("node");
    await user.click(link);
    expect(openTabMock).toHaveBeenCalledWith(
      "page",
      "notes/target.md",
      "Target Page",
    );
  });

  it("resolves an unresolved wikilink on click", async () => {
    resolveMock.mockResolvedValue({
      path: "inbox/new.md",
      title: "New Page",
    });
    const user = userEvent.setup();
    render(<MarkdownRenderer content="[[New Page|fresh]]" />);

    await user.click(screen.getByRole("link", { name: "fresh" }));
    expect(resolveMock).toHaveBeenCalledWith("New Page");
    await waitFor(() =>
      expect(openTabMock).toHaveBeenCalledWith(
        "page",
        "inbox/new.md",
        "New Page",
      ),
    );
  });
  it("resolves relative attachment and page links from the destination, not the browser route", async () => {
    const user = userEvent.setup();
    render(
      <MarkdownRenderer
        restricted
        pagePath="reports/tastings.md"
        attachmentPaths={
          new Map([
            ["media/bottle one.svg", "/api/vault/attachments/bottle%20one.svg"],
          ])
        }
        content={
          "![Bottle](../media/bottle%20one.svg)\n\n[Source](../notes/source.md)\n\n[Download](../media/bottle%20one.svg?download=1)\n\n![External](https://images.example.test/bottle.svg)"
        }
      />,
    );
    expect(screen.getByRole("img", { name: "Bottle" })).toHaveAttribute(
      "src",
      "/api/vault/attachments/bottle%20one.svg",
    );
    expect(screen.getByRole("img", { name: "External" })).toHaveAttribute(
      "src",
      "https://images.example.test/bottle.svg",
    );
    expect(screen.getByRole("link", { name: "Download" })).toHaveAttribute(
      "href",
      "/api/vault/attachments/bottle%20one.svg?download=1",
    );
    await user.click(screen.getByRole("link", { name: "Source" }));
    expect(openTabMock).toHaveBeenCalledWith("page", "notes/source.md");
  });
  it("opens full-size images without a page provider and keeps compact images hidden", async () => {
    const user = userEvent.setup();
    const content = "![Bottle](https://images.example.test/bottle.svg)";
    const view = render(<MarkdownRenderer restricted content={content} />);
    const trigger = screen.getByRole("button", { name: "Open image: Bottle" });
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(
      await screen.findByRole("dialog", { name: "Image viewer" }),
    ).toBeVisible();
    expect(screen.getByText("bottle.svg")).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(trigger).toHaveFocus());
    view.rerender(<MarkdownRenderer restricted compact content={content} />);
    expect(screen.queryByRole("img")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Open image: Bottle" }),
    ).toBeNull();
  });
  it("shows a bookmark as a plain outbound link, including in compact restricted previews", () => {
    const url = "https://example.org/archive/article";
    const view = render(
      <MarkdownRenderer compact restricted content={`\`\`\`bookmark\n${url}\n\`\`\`\n\nRead again.`} />,
    );
    expect(screen.getByRole("link", { name: url })).toHaveAttribute("href", url);
    expect(screen.getByText("Read again.")).toBeVisible();
    expect(view.container.querySelector("iframe, img, object, embed")).toBeNull();
    view.rerender(<MarkdownRenderer content={`\`\`\`bookmark future\n${url}\n\`\`\``} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(view.container.querySelector("code")).toHaveTextContent(url);
  });

  it("renders a mermaid fence as a toggleable diagram", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <MarkdownRenderer content={"```mermaid\ngraph TD;\n  a-->b;\n```"} />,
    );

    await screen.findByTestId("mermaid-diagram");
    expect(container.querySelector("pre")).toHaveClass("sr-only");

    await user.click(screen.getByRole("button", { name: "Show diagram" }));

    expect(screen.queryByTestId("mermaid-diagram")).toBeNull();
    expect(container.querySelector("pre")).toHaveTextContent("graph TD;");
    expect(container.querySelector("pre")).not.toHaveClass("sr-only");
  });

  it("leaves other fenced languages as plain code blocks", () => {
    render(<MarkdownRenderer content={"```rust\nfn main() {}\n```"} />);

    expect(screen.queryByTestId("mermaid-block-header")).toBeNull();
    expect(screen.queryByRole("button", { name: "Show diagram" })).toBeNull();
  });

  it("copies a fenced code block's text via its copy button", async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, "writeText");
    render(<MarkdownRenderer content={"```js\nconst answer = 42;\n```"} />);

    await user.click(screen.getByRole("button", { name: "Copy code" }));

    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        expect.stringContaining("const answer = 42;"),
      ),
    );
  });

  it("does not add a copy button to inline code", () => {
    render(<MarkdownRenderer content={"some `inline` code"} />);
    expect(screen.queryByRole("button", { name: "Copy code" })).toBeNull();
  });

  it("marks recognized external resources without changing their accessible name", () => {
    render(
      <MarkdownRenderer
        content={
          "[Wikipedia](https://en.wikipedia.org/wiki/Hypertext) and [ordinary](https://example.com)"
        }
      />,
    );

    const wikipedia = screen.getByRole("link", { name: "Wikipedia" });
    expect(wikipedia).toHaveAttribute("data-link-resource", "wikipedia");
    expect(wikipedia).toHaveTextContent("Wikipedia");
    expect(screen.getByRole("link", { name: "ordinary" })).not.toHaveAttribute(
      "data-link-resource",
    );
  });

  it("expands prefixed external links to their external URL", () => {
    render(<MarkdownRenderer content="[paper](arxiv:2301.00001)" />);
    const link = screen.getByRole("link", { name: "paper" });
    expect(link).toHaveAttribute("href", "https://arxiv.org/abs/2301.00001");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("data-link-resource", "arxiv");
  });

  it("marks internal page links and wikilinks with the wikilink mark", () => {
    render(
      <MarkdownRenderer content="[Local](/pages/notes/local.md) and [[Other Page]]" />,
    );
    expect(screen.getByRole("link", { name: "Local" })).toHaveAttribute(
      "data-link-resource",
      "wikilink",
    );
    expect(screen.getByRole("link", { name: "Other Page" })).toHaveAttribute(
      "data-link-resource",
      "wikilink",
    );
  });

  it("renders both delimiter families as inline and display math", () => {
    const { container } = render(
      <MarkdownRenderer
        content={String.raw`Dollar inline $x^2$ and backslash inline \(y + 1\).

$$
z = x + y
$$

\[
w = z^2
\]`}
      />,
    );

    expect(container.querySelectorAll(".katex")).toHaveLength(4);
    expect(
      container.querySelectorAll("span.folio-math:not(.folio-math--display)"),
    ).toHaveLength(2);
    expect(container.querySelectorAll("div.folio-math--display")).toHaveLength(
      2,
    );
  });

  it("preserves the exact authored source when TeX is invalid", () => {
    const source = String.raw`\(\notACommand{\)`;
    const { container } = render(<MarkdownRenderer content={source} />);

    const fallback = container.querySelector(".folio-math--invalid");
    expect(fallback).toHaveTextContent(source);
    expect(fallback).toHaveAttribute("aria-invalid", "true");
    expect(fallback).not.toHaveTextContent("KaTeX parse error");
  });

  it("excludes inline and fenced code from math rendering", () => {
    const { container } = render(
      <MarkdownRenderer
        content={"Inline code: `$x$`.\n\n```tex\n$$\nx^2\n$$\n```"}
      />,
    );

    expect(container.querySelector(".katex")).toBeNull();
    expect(screen.getByText("$x$")).toBeTruthy();
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === "CODE" &&
          element.textContent?.trim() === "$$\nx^2\n$$",
      ),
    ).toBeTruthy();
  });

  it("keeps raw HTML escaped", () => {
    const source =
      '<button type="button">activate</button><img src="https://example.test/math.png">';
    const { container } = render(<MarkdownRenderer content={source} />);

    expect(container.querySelector("button")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container).toHaveTextContent(source);
  });

  it("resolves CAS links and images through the vault blob endpoint", () => {
    render(
      <MarkdownRenderer
        content={
          "[Archived snapshot](cas:sha256:snapshot)\n\n![Archived image](cas:sha256:image)"
        }
      />,
    );

    expect(
      screen.getByRole("link", { name: "Archived snapshot" }),
    ).toHaveAttribute("href", "/api/vault/cas/sha256:snapshot");
    expect(screen.getByRole("img", { name: "Archived image" })).toHaveAttribute(
      "src",
      "/api/vault/cas/sha256:image",
    );
  });

  it("keeps block references inside link labels literal and non-interactive", () => {
    render(
      <MarkdownRenderer
        content={
          "[**See ((abc123DEF0))**](target.md) [Reference ((abc123DEF0))][source]\n\n[source]: source.md"
        }
      />,
    );

    expect(
      screen.getByRole("link", { name: "See ((abc123DEF0))" }),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Reference ((abc123DEF0))" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: "Open referenced block in Source",
      }),
    ).toBeNull();
    expect(useBlockMock).not.toHaveBeenCalled();
  });

  it("renders block content for a block reference", async () => {
    mockBlock("abc123DEF0", "Rendered from source");

    render(<MarkdownRenderer content="Before ((abc123DEF0)) after" />);

    expect(await screen.findByText("Rendered from source")).toBeVisible();
  });

  it("does not recursively resolve a nested reference in source content", async () => {
    mockBlock("abc123DEF0", "Outer ((nested1234))");

    render(<MarkdownRenderer content="((abc123DEF0))" />);

    expect(await screen.findByText(/Outer \(\(nested1234\)\)/)).toBeVisible();
    expect(blockFetches()).toEqual(["abc123DEF0"]);
  });

  it("opens a block reference source through the shared page callback", async () => {
    mockBlock("abc123DEF0", "Rendered from source");
    const user = userEvent.setup();
    render(<MarkdownRenderer content="((abc123DEF0))" />);

    await user.click(
      await screen.findByRole("button", {
        name: "Open referenced block in Source",
      }),
    );

    expect(openTabMock).toHaveBeenCalledWith("page", "source.md", "Source", {
      blockId: "abc123DEF0",
    });
  });

  it("renders malformed private block URLs as inert text", () => {
    render(
      <MarkdownRenderer content="[Malformed](clepsydra-block:short) [Unknown](other-scheme:abc123DEF0)" />,
    );

    expect(screen.getByText("Malformed").closest("a")).toBeNull();
    expect(screen.getByText("Unknown").closest("a")).toHaveAttribute(
      "href",
      "",
    );
  });

  it("does not preserve private block schemes in image destinations", () => {
    render(
      <MarkdownRenderer content="![Private](clepsydra-block:abc123DEF0)" />,
    );

    expect(screen.getByRole("img", { name: "Private" })).not.toHaveAttribute(
      "src",
    );
    expect(useBlockMock).not.toHaveBeenCalled();
  });

  it("renders dict: links without stripping the scheme and opens DictionaryModal on click", async () => {
    const user = userEvent.setup();
    render(
      <MarkdownRenderer
        pagePath="notes/index.md"
        content="See [winter sun](dict:apricity), [stone](dict:lapis_lazuli), and ![Bad](dict:apricity)."
      />,
    );

    const link = screen.getByRole("link", { name: "winter sun" });
    expect(link).toHaveAttribute("href", "dict:apricity");
    expect(link).toHaveAttribute("data-link-resource", "dictionary");
    expect(screen.getByRole("img", { name: "Bad" })).not.toHaveAttribute("src");

    await user.click(link);
    expect(useUiStore.getState().dictionaryDialog).toEqual({
      word: "apricity",
    });

    await user.click(screen.getByRole("link", { name: "stone" }));
    expect(useUiStore.getState().dictionaryDialog).toEqual({
      word: "lapis lazuli",
    });
  });
});
