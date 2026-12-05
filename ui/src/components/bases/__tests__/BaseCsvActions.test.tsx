import { readFileSync } from "node:fs";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import type { BaseCsvPreviewResponse } from "#/api/base-csv";
import type { CreateBaseRequest } from "#/api/bases";
import {
  BaseCsvActions,
  CreateBaseFromFile,
} from "#/components/bases/BaseCsvActions";

const transport = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn() }));
vi.mock("#/api/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchClient: transport,
}));
afterEach(() => vi.resetAllMocks());

function renderActions() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <BaseCsvActions
        slug="books"
        view="Reading"
        query={{ columns: ["title"] }}
      />
    </QueryClientProvider>,
  );
}

describe("Base CSV actions", () => {
  it("requires a server preview and explicit approval before importing pasted rows", async () => {
    const user = userEvent.setup();
    renderActions();
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    const dialog = screen.getByRole("dialog", { name: "Import spreadsheet" });
    expect(
      within(dialog).getByRole("button", { name: "Preview import" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Import rows" }),
    ).toBeDisabled();
    await user.type(
      within(dialog).getByRole("textbox", { name: "CSV content" }),
      "Title,Score\nDune,5",
    );
    expect(
      within(dialog).getByRole("button", { name: "Preview import" }),
    ).toBeEnabled();
    expect(
      within(dialog).getByRole("button", { name: "Import rows" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByText(
        /No pages or property declarations are written by preview/,
      ),
    ).toBeVisible();
  });

  it("discards unfinished input when the dialog is closed", async () => {
    const user = userEvent.setup();
    renderActions();
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    await user.type(
      screen.getByRole("textbox", { name: "CSV content" }),
      "title\nDune",
    );
    await user.click(screen.getByRole("button", { name: "Close dialog" }));
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    expect(screen.getByRole("textbox", { name: "CSV content" })).toHaveValue(
      "",
    );
    expect(screen.getByRole("button", { name: "Import rows" })).toBeDisabled();
  });

  it("previews the selected Excel worksheet against the open Base view", async () => {
    const user = userEvent.setup();
    renderActions();
    transport.GET.mockResolvedValue({ data: { revision: "current" } });
    transport.POST.mockResolvedValue({
      error: { error: "Review the title mapping", status: 422 },
    });
    await user.click(
      screen.getByRole("button", { name: "Import spreadsheet" }),
    );
    const fileInput = screen
      .getByRole("dialog")
      .querySelector<HTMLInputElement>("input[type=file]");
    assert(fileInput);
    const bytes = Uint8Array.from(
      readFileSync("src/components/bases/__tests__/fixtures/import-1904.xlsx"),
    );
    await user.upload(fileInput, new File([bytes], "Book prices.xlsx"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/cached/i);
    const review = screen.getByRole("button", { name: "Preview import" });
    expect(review).toBeDisabled();
    await user.click(screen.getByRole("button", { name: /Worksheet/ }));
    await user.click(screen.getByRole("option", { name: "Reading" }));
    await screen.findByDisplayValue(/Stone, ""Lamp""/);
    await user.click(review);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Review the title mapping",
    );
    expect(transport.POST).toHaveBeenCalledExactlyOnceWith(
      "/api/vault/bases/{slug}/views/{view}/import/preview",
      {
        params: { path: { slug: "books", view: "Reading" } },
        body: expect.objectContaining({
          base_revision: "current",
          csv: expect.stringContaining(
            '2024-02-29,false,3.25,0,"line one\nline two"',
          ),
        }),
      },
    );
  });

  it("pins the created Base and retries only confirmed failures after another approved preview", async () => {
    const user = userEvent.setup();
    const draft: CreateBaseRequest = {
      slug: "books",
      definition: {
        name: "Books",
        filter: { field: "tags", op: "contains", value: "base/books" },
        views: [{ name: "All", columns: ["title", "tags"] }],
      },
    };
    const saved = {
      ...draft.definition,
      slug: "books",
      revision: "saved",
      diagnostics: [],
    };
    const onCreate = vi.fn().mockResolvedValue(saved);
    const preview: BaseCsvPreviewResponse = {
      base_revision: "",
      valid: true,
      mappings: [
        { column: 0, header: "Title", field: "title" },
        { column: 1, header: "Tags", field: "tags" },
      ],
      declarations: [],
      diagnostics: [],
      rows: ["Dune", "Emma", "Jane Eyre"].map((title, i) => ({
        title,
        row: 2 + i,
        fields: { tags: ["read", "base/books"] },
        diagnostics: [],
      })),
    };
    const csv = "Title,Tags\nDune,read\nEmma,read\nJane Eyre,read";
    const page = (title: string) => ({
      data: { id: title, title, path: `${title}.md`, revision: "1" },
    });
    transport.POST.mockResolvedValueOnce({ data: { preview, base: draft } })
      .mockResolvedValueOnce(page("Dune"))
      .mockResolvedValueOnce({
        error: { status: 422, error: "Member rejected" },
      })
      .mockRejectedValueOnce(new Error("Response lost"))
      .mockResolvedValueOnce({ data: { ...preview, base_revision: "fresh" } })
      .mockResolvedValueOnce(page("Emma"));
    transport.GET.mockResolvedValue({
      data: { ...saved, revision: "fresh", member_creation: [] },
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CreateBaseFromFile onCreate={onCreate} />
      </QueryClientProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "Create Base from file" }),
    );
    await user.clear(screen.getByRole("textbox", { name: "Base name" }));
    await user.type(
      screen.getByRole("textbox", { name: "Base name" }),
      "Books",
    );
    expect(screen.getByRole("textbox", { name: "Base slug" })).toHaveValue(
      "books",
    );
    await user.type(screen.getByRole("textbox", { name: "CSV content" }), csv);
    await user.click(screen.getByRole("button", { name: "Preview import" }));
    expect(await screen.findByText("Membership tag: base/books")).toBeVisible();
    expect(screen.getByText("View columns: title, tags")).toBeVisible();
    expect(onCreate).not.toHaveBeenCalled();
    const apply = screen.getByRole("button", {
      name: "Create Base and import rows",
    });
    expect(apply).toBeDisabled();
    await user.click(
      screen.getByRole("checkbox", { name: /I approve creating/i }),
    );
    await user.click(apply);
    expect(
      await screen.findByText("1 created · 1 failed · 1 uncertain"),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Books" })).toHaveAttribute(
      "href",
      "/bases/books",
    );
    expect(screen.getByRole("textbox", { name: "Base slug" })).toBeDisabled();
    const retry = screen.getByRole("button", { name: "Retry failed rows" });
    expect(retry).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Preview import" }));
    expect(retry).toBeDisabled();
    await user.click(
      await screen.findByRole("checkbox", {
        name: /I approve these valid rows/i,
      }),
    );
    await user.click(retry);
    expect(
      await screen.findByText("2 created · 0 failed · 1 uncertain"),
    ).toBeVisible();
    expect(onCreate).toHaveBeenCalledExactlyOnceWith(draft);
    const members = transport.POST.mock.calls.filter(([path]) =>
      path.endsWith("/members"),
    );
    expect(members.map(([, { body }]) => body.title)).toEqual([
      "Dune",
      "Emma",
      "Jane Eyre",
      "Emma",
    ]);
    expect(members.at(-1)?.[1].body).toMatchObject({
      base_revision: "fresh",
      fields: { tags: ["read", "base/books"] },
    });
  });

  it("does not attempt rows or offer another creation when the Base creation response is lost", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn().mockRejectedValue(new Error("Disconnected"));
    transport.POST.mockResolvedValue({
      data: {
        base: {
          slug: "books",
          definition: {
            name: "Books",
            views: [{ name: "All", columns: ["title"] }],
          },
        },
        preview: {
          base_revision: "",
          valid: true,
          diagnostics: [],
          declarations: [],
          mappings: [{ column: 0, header: "Title", field: "title" }],
          rows: [{ row: 2, title: "Dune", fields: {}, diagnostics: [] }],
        },
      },
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CreateBaseFromFile onCreate={onCreate} />
      </QueryClientProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "Create Base from file" }),
    );
    await user.click(screen.getByRole("textbox", { name: "CSV content" }));
    await user.paste("Title\nDune");
    await user.click(screen.getByRole("button", { name: "Preview import" }));
    await user.click(
      await screen.findByRole("checkbox", { name: /I approve creating/i }),
    );
    await user.click(
      screen.getByRole("button", { name: "Create Base and import rows" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /No rows were attempted/,
    );
    expect(
      screen.getByRole("button", { name: "Preview import" }),
    ).toBeDisabled();
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(transport.POST).toHaveBeenCalledTimes(1);
  });
});
