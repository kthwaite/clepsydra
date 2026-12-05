import { act, renderHook } from "@testing-library/react";
import type { Descendant, Editor } from "slate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePageEditor } from "../usePageEditor";

const { usePageMock, useUpdatePageMock, mutateAsyncMock, refetchPageMock } =
  vi.hoisted(() => ({
    usePageMock: vi.fn(),
    useUpdatePageMock: vi.fn(),
    mutateAsyncMock: vi.fn(),
    refetchPageMock: vi.fn(),
  }));

vi.mock("#/api/pages", () => ({
  usePage: usePageMock,
  useUpdatePage: useUpdatePageMock,
}));

// The runtime supports withResolvers; the app's TypeScript lib predates it.
const promiseWithResolvers = Promise as PromiseConstructor & {
  withResolvers<T>(): {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (reason?: unknown) => void;
  };
};

function paragraph(text: string): Descendant[] {
  return [{ type: "paragraph", children: [{ text }] }] as Descendant[];
}

function astChangeEditor(): Editor {
  return {
    operations: [{ type: "insert_text", path: [0, 0], offset: 0, text: "x" }],
  } as unknown as Editor;
}

interface MockPage {
  path: string;
  canonical_name: string;
  body: string;
  revision: string;
  kind: string;
  inferred: boolean;
  project: null;
  meta: {
    id: string;
    title: string | null;
    tags: string[];
    aliases: string[];
    attachments: string[];
  };
}

function makePage(body: string): MockPage {
  return {
    path: "notes/page.md",
    canonical_name: "page",
    body: `${body}\n`,
    revision: "rev-a",
    kind: "NOTE",
    inferred: true,
    project: null,
    meta: {
      id: "019fc7fc-5ceb-7cd1-a312-e03266ff3f62",
      title: null,
      tags: [],
      aliases: [],
      attachments: [],
    },
  };
}

const ARCHIVE_META = {
  blobs: [],
  byline: "A. Writer",
  canonical_url: "https://example.com/an-article",
  captured_at: "2026-08-13T12:00:00Z",
  content_hash: "content-hash",
  description: "An archived article.",
  domain: "example.com",
  excerpt: "A short excerpt.",
  lang: "en",
  published_time: "2026-08-12T09:00:00Z",
  resource_count: 0,
  site_name: "Example",
  snapshot_hash: "snapshot-hash",
  source_hash: "source-hash",
  url: "https://example.com/an-article",
};

function revisionConflict(currentRevision = "rev-b") {
  return {
    status: 409,
    error: "page changed since it was loaded",
    detail: {
      code: "revision_conflict",
      current_revision: currentRevision,
    },
    hint: null,
  };
}

describe("usePageEditor save sequencing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    usePageMock.mockReturnValue({
      data: makePage("A"),
      isLoading: false,
      error: null,
      refetch: refetchPageMock,
    });
    refetchPageMock.mockResolvedValue({ data: makePage("A") });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("unions same-tick attachments and edits during a serialized save", async () => {
    const page = makePage("A");
    page.meta.attachments = ["existing.pdf"];
    usePageMock.mockReturnValue({
      data: page,
      isLoading: false,
      error: null,
      refetch: refetchPageMock,
    });
    const pending: {
      request: { body: Record<string, unknown> };
      resolve: (page: MockPage) => void;
    }[] = [];
    const mutateAsync = vi.fn((request: { body: Record<string, unknown> }) => {
      const { promise, resolve } =
        promiseWithResolvers.withResolvers<MockPage>();
      pending.push({ request, resolve });
      return promise;
    });
    useUpdatePageMock.mockReturnValue({ mutateAsync });
    const { result, unmount } = renderHook(() =>
      usePageEditor("notes/page.md"),
    );

    let flight!: Promise<void>;
    act(() => {
      result.current.attachAttachment("photos/cafe\u0301.png");
      result.current.attachAttachment("photos/café.png");
      result.current.attachAttachment("report.pdf");
      result.current.setBodyMarkdown("Body B\n");
      flight = result.current.saveNow();
    });
    const firstAttachments = ["existing.pdf", "photos/café.png", "report.pdf"];
    expect(result.current.attachments).toEqual(firstAttachments);
    expect(pending).toHaveLength(1);
    expect(pending[0].request.body).toMatchObject({
      expected_revision: "rev-a",
      attachments: firstAttachments,
      body: "Body B\n",
    });

    act(() => {
      result.current.attachAttachment("later.png");
      result.current.setBodyMarkdown("Body C\n");
      flight = result.current.saveNow();
    });
    await act(async () => {
      pending[0].resolve({
        ...makePage("Body B"),
        revision: "rev-b",
        meta: { ...page.meta, attachments: firstAttachments },
      });
      await Promise.resolve();
    });

    const allAttachments = [...firstAttachments, "later.png"];
    expect(pending).toHaveLength(2);
    expect(pending[1].request.body).toMatchObject({
      expected_revision: "rev-b",
      attachments: allAttachments,
      body: "Body C\n",
    });
    await act(async () => {
      pending[1].resolve({
        ...makePage("Body C"),
        revision: "rev-c",
        meta: { ...page.meta, attachments: allAttachments },
      });
      await flight;
    });
    expect(result.current.attachments).toEqual(allAttachments);
    expect(result.current.getPlaintext()).toBe("Body C\n");
    expect(result.current.saveStatus).toBe("saved");
    unmount();
  });

  it("attaches without serializing an untouched body and skips duplicates", async () => {
    const page = makePage("<custom>Preserve unsupported Markdown</custom>");
    usePageMock.mockReturnValue({
      data: page,
      isLoading: false,
      error: null,
      refetch: refetchPageMock,
    });
    mutateAsyncMock.mockResolvedValue({
      ...page,
      revision: "rev-b",
      meta: { ...page.meta, attachments: ["report.pdf"] },
    });
    useUpdatePageMock.mockReturnValue({ mutateAsync: mutateAsyncMock });
    const { result } = renderHook(() => usePageEditor("notes/page.md"));
    await act(async () => {
      result.current.attachAttachment("report.pdf");
      await result.current.saveNow();
    });
    expect(mutateAsyncMock.mock.calls[0][0].body).toEqual({
      expected_revision: "rev-a",
      attachments: ["report.pdf"],
    });
    await act(async () => {
      result.current.attachAttachment("report.pdf");
      await result.current.saveNow();
    });
    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
    expect(result.current.getPlaintext()).toBe(page.body);
  });

  it("does not attach an upload completing after navigation, including a return to the old path", () => {
    useUpdatePageMock.mockReturnValue({ mutateAsync: mutateAsyncMock });
    const { result, rerender } = renderHook(
      ({ path }: { path: string }) => usePageEditor(path),
      { initialProps: { path: "notes/page.md" } },
    );
    const attachToOldPage = result.current.attachAttachment;
    usePageMock.mockReturnValue({
      data: undefined,
      isLoading: true,
      error: null,
      refetch: refetchPageMock,
    });
    rerender({ path: "notes/other.md" });
    act(() => attachToOldPage("late.png"));
    expect(result.current.attachments).toEqual([]);

    usePageMock.mockReturnValue({
      data: makePage("A"),
      isLoading: false,
      error: null,
      refetch: refetchPageMock,
    });
    rerender({ path: "notes/page.md" });
    act(() => attachToOldPage("late.png"));
    expect(result.current.attachments).toEqual([]);
    expect(mutateAsyncMock).not.toHaveBeenCalled();
  });

  it("exposes archive metadata from the existing page query", () => {
    const page = makePage("A");
    usePageMock.mockReturnValue({
      data: {
        ...page,
        meta: { ...page.meta, archive: ARCHIVE_META },
      },
      isLoading: false,
      error: null,
      refetch: refetchPageMock,
    });
    useUpdatePageMock.mockReturnValue({ mutateAsync: mutateAsyncMock });

    const { result } = renderHook(() =>
      usePageEditor("archive/example.com/an-article.md"),
    );

    expect(result.current.archive).toEqual(ARCHIVE_META);
  });

  it("saves protected archive tags without sending or changing the body", async () => {
    const archivedPage = {
      ...makePage("Captured body bytes"),
      path: "archive/example.com/an-article.md",
      kind: "ARCHIVE",
      inferred: false,
      readonly: true,
      computed_tags: ["archive"],
      meta: {
        ...makePage("Captured body bytes").meta,
        tags: ["saved"],
        archive: ARCHIVE_META,
      },
    };
    const updatedPage = {
      ...archivedPage,
      revision: "rev-b",
      meta: {
        ...archivedPage.meta,
        tags: ["saved", "reading"],
      },
    };
    usePageMock.mockReturnValue({
      data: archivedPage,
      isLoading: false,
      error: null,
      refetch: refetchPageMock,
    });
    mutateAsyncMock.mockResolvedValue(updatedPage);
    useUpdatePageMock.mockReturnValue({ mutateAsync: mutateAsyncMock });

    const { result } = renderHook(() =>
      usePageEditor("archive/example.com/an-article.md"),
    );
    act(() => result.current.setTags(["saved", "reading"]));
    await act(async () => {
      await result.current.saveNow();
    });

    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
    const request = mutateAsyncMock.mock.calls[0][0];
    expect(request.body).toEqual({
      expected_revision: "rev-a",
      tags: ["saved", "reading"],
    });
    expect(Object.hasOwn(request.body, "body")).toBe(false);
    expect(result.current.saveStatus).toBe("saved");
    expect(result.current.tags).toEqual(["saved", "reading"]);
    expect(result.current.bodyMarkdown).toBe("Captured body bytes\n");
    expect(result.current.archive).toEqual(ARCHIVE_META);
  });

  it("serializes overlapping saves and advances the expected revision", async () => {
    const pending: Array<{
      request: { body: Record<string, unknown> };
      resolve: (page: MockPage) => void;
    }> = [];
    const mutateAsync = vi.fn(
      (request: { body: Record<string, unknown> }) =>
        new Promise<MockPage>((resolve) => {
          pending.push({ request, resolve });
        }),
    );
    useUpdatePageMock.mockReturnValue({ mutateAsync });

    const { result, unmount } = renderHook(() =>
      usePageEditor("notes/page.md"),
    );
    act(() => result.current.onSlateChange(paragraph("B"), astChangeEditor()));
    act(() => vi.advanceTimersByTime(1500));
    expect(pending).toHaveLength(1);
    expect(pending[0].request.body.expected_revision).toBe("rev-a");

    act(() => result.current.onSlateChange(paragraph("C"), astChangeEditor()));
    let saveFlight!: Promise<void>;
    act(() => {
      saveFlight = result.current.saveNow();
    });
    expect(pending).toHaveLength(1);

    await act(async () => {
      pending[0].resolve({ ...makePage("B"), revision: "rev-b" });
      await Promise.resolve();
    });

    expect(pending).toHaveLength(2);
    expect(pending[1].request.body.expected_revision).toBe("rev-b");
    expect(pending[1].request.body.body).toBe("C\n");
    await act(async () => {
      pending[1].resolve({ ...makePage("C"), revision: "rev-c" });
      await saveFlight;
    });
    unmount();
  });

  it("decodes plain API conflicts without retrying automatically", async () => {
    mutateAsyncMock.mockRejectedValue(revisionConflict());
    useUpdatePageMock.mockReturnValue({ mutateAsync: mutateAsyncMock });

    const { result } = renderHook(() => usePageEditor("notes/page.md"));
    act(() => result.current.onSlateChange(paragraph("B"), astChangeEditor()));
    await act(async () => {
      vi.advanceTimersByTime(1500);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
    expect(result.current.saveStatus).toBe("error");
    expect(result.current.saveError).toBe("page changed since it was loaded");
    expect(result.current.revisionConflict).toEqual({
      currentRevision: "rev-b",
    });

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });
    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
  });

  it("keeps a conflict unresolved when local content reverts", async () => {
    mutateAsyncMock.mockRejectedValue(revisionConflict());
    useUpdatePageMock.mockReturnValue({ mutateAsync: mutateAsyncMock });

    const { result } = renderHook(() => usePageEditor("notes/page.md"));
    act(() => result.current.onSlateChange(paragraph("B"), astChangeEditor()));
    await act(async () => {
      vi.advanceTimersByTime(1500);
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => result.current.onSlateChange(paragraph("A"), astChangeEditor()));
    await act(async () => {
      await expect(result.current.saveNow()).rejects.toThrow(
        "Resolve the revision conflict first.",
      );
    });

    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
    expect(result.current.saveStatus).toBe("error");
    expect(result.current.revisionConflict).toEqual({
      currentRevision: "rev-b",
    });
  });

  it("reloads server content only after explicit conflict recovery", async () => {
    mutateAsyncMock.mockRejectedValue(revisionConflict());
    useUpdatePageMock.mockReturnValue({ mutateAsync: mutateAsyncMock });
    const latest = {
      ...makePage("External"),
      revision: "rev-b",
      meta: {
        ...makePage("External").meta,
        title: "External title",
        attachments: ["external.pdf"],
      },
    };
    refetchPageMock.mockResolvedValue({ data: latest });

    const { result } = renderHook(() => usePageEditor("notes/page.md"));
    const editorRevision = result.current.editorRevision;
    act(() => result.current.onSlateChange(paragraph("B"), astChangeEditor()));
    act(() => result.current.attachAttachment("local.png"));
    await act(async () => {
      vi.advanceTimersByTime(1500);
      await Promise.resolve();
      await Promise.resolve();
    });

    await act(async () => {
      await result.current.reloadAfterConflict();
    });

    expect(refetchPageMock).toHaveBeenCalledTimes(1);
    expect(result.current.title).toBe("External title");
    expect(result.current.attachments).toEqual(["external.pdf"]);
    expect(result.current.editorRevision).toBeGreaterThan(editorRevision);
    expect(result.current.revisionConflict).toBeNull();
    expect(result.current.saveStatus).toBe("saved");
  });
});

describe("usePageEditor debounce survival", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    usePageMock.mockReturnValue({
      data: makePage("A"),
      isLoading: false,
      error: null,
      refetch: refetchPageMock,
    });
    mutateAsyncMock.mockResolvedValue(makePage("B"));
    // The real useMutation returns a fresh result object on every render
    // (only .mutateAsync is referentially stable). A stable mock here would
    // hide any code path that keys effects on the mutation object's identity.
    useUpdatePageMock.mockImplementation(() => ({
      mutateAsync: mutateAsyncMock,
    }));
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("fires the debounced save for a lone edit despite status re-renders", () => {
    const { result } = renderHook(() => usePageEditor("notes/page.md"));

    act(() => {
      result.current.onSlateChange(paragraph("B"), astChangeEditor());
    });
    expect(mutateAsyncMock).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(1500);
    });

    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
  });

  it("flushes a pending save on unmount instead of dropping it", () => {
    const { result, unmount } = renderHook(() =>
      usePageEditor("notes/page.md"),
    );

    act(() => {
      result.current.onSlateChange(paragraph("B"), astChangeEditor());
    });
    unmount();

    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
  });
});

function notFoundError() {
  return { status: 404, error: "page not found", detail: null, hint: null };
}

const TODAY_PATH = "journals/2026-08-06.md";
const PAST_PATH = "journals/2026-08-05.md";
const CANONICAL_TODAY_PATH = "journals/20260808T005500Z--2026-08-06--a1b2c3.md";

function ensuredPage(body = "") {
  return {
    path: CANONICAL_TODAY_PATH,
    revision: "rev-e",
    body,
    meta: { title: "2026-08-06", tags: ["journal"], aliases: [] },
  };
}

async function flushDraftSave() {
  await act(async () => {
    vi.advanceTimersByTime(1500);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("usePageEditor draft mode", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    usePageMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: notFoundError(),
      refetch: refetchPageMock,
    });
    useUpdatePageMock.mockImplementation(() => ({
      mutateAsync: mutateAsyncMock,
    }));
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("unions template attachments with uploads made before and during draft creation", async () => {
    const template = {
      ...ensuredPage(),
      meta: { ...ensuredPage().meta, attachments: ["template.pdf"] },
    };
    const creation = promiseWithResolvers.withResolvers<{
      page: typeof template;
      created: boolean;
    }>();
    const ensure = vi.fn(() => creation.promise);
    mutateAsyncMock.mockImplementation(async (request) => ({
      ...makePage("Draft"),
      path: template.path,
      revision: "rev-f",
      meta: {
        ...makePage("Draft").meta,
        ...template.meta,
        attachments: request.body.attachments,
      },
    }));
    const { result } = renderHook(() => usePageEditor(TODAY_PATH, { ensure }));
    let flight!: Promise<void>;
    act(() => {
      result.current.attachAttachment("first.png");
      result.current.setBodyMarkdown("Draft\n");
      flight = result.current.saveNow();
    });
    act(() => {
      result.current.attachAttachment("second.png");
      flight = result.current.saveNow();
    });
    await act(async () => {
      creation.resolve({ page: template, created: true });
      await flight;
    });

    expect(mutateAsyncMock).toHaveBeenCalledTimes(2);
    expect(mutateAsyncMock.mock.calls[0][0]).toMatchObject({
      params: { path: { path: CANONICAL_TODAY_PATH } },
      body: {
        expected_revision: "rev-e",
        attachments: ["template.pdf", "first.png"],
        body: "Draft\n",
      },
    });
    expect(mutateAsyncMock.mock.calls[1][0].body).toEqual({
      expected_revision: "rev-f",
      attachments: ["template.pdf", "first.png", "second.png"],
    });
    expect(result.current.attachments).toEqual([
      "template.pdf",
      "first.png",
      "second.png",
    ]);
    expect(result.current.getPlaintext()).toBe("Draft\n");
    expect(result.current.saveStatus).toBe("saved");
  });

  it("enters draft state on 404 when ensure is provided", () => {
    const ensure = vi.fn();
    const { result } = renderHook(() =>
      usePageEditor("journals/2026-08-06.md", { ensure }),
    );
    expect(result.current.isDraft).toBe(true);
    expect(result.current.error).toBeNull();
    expect(result.current.saveStatus).toBe("saved");
    expect(ensure).not.toHaveBeenCalled();
  });

  it("still surfaces the 404 as an error without ensure", () => {
    const { result } = renderHook(() =>
      usePageEditor("journals/2026-08-06.md"),
    );
    expect(result.current.isDraft).toBe(false);
    expect(result.current.error).not.toBeNull();
  });

  it("ensures before the first update and adopts the template", async () => {
    const ensure = vi
      .fn()
      .mockResolvedValue({ page: ensuredPage(), created: true });
    mutateAsyncMock.mockResolvedValue({ ...makePage("B"), revision: "rev-f" });
    const { result } = renderHook(() =>
      usePageEditor("journals/2026-08-06.md", { ensure }),
    );

    act(() => result.current.onSlateChange(paragraph("B"), astChangeEditor()));
    await flushDraftSave();

    expect(ensure).toHaveBeenCalledTimes(1);
    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
    expect(ensure.mock.invocationCallOrder[0]).toBeLessThan(
      mutateAsyncMock.mock.invocationCallOrder[0],
    );
    const request = mutateAsyncMock.mock.calls[0][0];
    expect(request.params.path.path).toBe(CANONICAL_TODAY_PATH);
    expect(request.body.expected_revision).toBe("rev-e");
    expect(request.body.body).toBe("B\n");
    // Untouched template metadata is adopted, not re-sent.
    expect(request.body.title).toBeUndefined();
    expect(result.current.title).toBe("2026-08-06");
    expect(result.current.tags).toEqual(["journal"]);
    expect(result.current.isDraft).toBe(false);
  });

  it("keeps a user-typed title through the first save", async () => {
    const ensure = vi
      .fn()
      .mockResolvedValue({ page: ensuredPage(), created: true });
    mutateAsyncMock.mockResolvedValue({ ...makePage(""), revision: "rev-f" });
    const { result } = renderHook(() =>
      usePageEditor("journals/2026-08-06.md", { ensure }),
    );

    act(() => result.current.setTitle("My day"));
    await flushDraftSave();

    const request = mutateAsyncMock.mock.calls[0][0];
    expect(request.body.title).toBe("My day");
    expect(result.current.title).toBe("My day");
  });

  it("retries ensure on the next save after a failure", async () => {
    const ensure = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue({ page: ensuredPage(), created: true });
    mutateAsyncMock.mockResolvedValue({ ...makePage("B"), revision: "rev-f" });
    const { result } = renderHook(() =>
      usePageEditor("journals/2026-08-06.md", { ensure }),
    );

    act(() => result.current.onSlateChange(paragraph("B"), astChangeEditor()));
    await flushDraftSave();
    expect(result.current.saveStatus).toBe("error");
    expect(mutateAsyncMock).not.toHaveBeenCalled();
    expect(result.current.isDraft).toBe(true);

    act(() => result.current.onSlateChange(paragraph("Bx"), astChangeEditor()));
    await flushDraftSave();
    expect(ensure).toHaveBeenCalledTimes(2);
    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
  });

  it("adopts an existing empty journal without conflict", async () => {
    const ensure = vi
      .fn()
      .mockResolvedValue({ page: ensuredPage(""), created: false });
    mutateAsyncMock.mockResolvedValue({ ...makePage("B"), revision: "rev-f" });
    const { result } = renderHook(() =>
      usePageEditor("journals/2026-08-06.md", { ensure }),
    );

    act(() => result.current.onSlateChange(paragraph("B"), astChangeEditor()));
    await flushDraftSave();

    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
    expect(result.current.revisionConflict).toBeNull();
  });

  it("raises the conflict flow when the page already has content", async () => {
    const ensure = vi.fn().mockResolvedValue({
      page: ensuredPage("Someone else\n"),
      created: false,
    });
    const { result } = renderHook(() =>
      usePageEditor("journals/2026-08-06.md", { ensure }),
    );

    act(() => result.current.onSlateChange(paragraph("B"), astChangeEditor()));
    await flushDraftSave();

    expect(mutateAsyncMock).not.toHaveBeenCalled();
    expect(result.current.saveStatus).toBe("error");
    expect(result.current.revisionConflict).toEqual({
      currentRevision: "rev-e",
    });
  });

  it("resets the baseline when the path changes into a draft", async () => {
    const loadedPage = {
      ...makePage("Old body"),
      path: "journals/2026-08-05.md",
      revision: "rev-old",
      meta: { ...makePage("Old body").meta, title: "2026-08-05" },
    };
    usePageMock.mockReturnValue({
      data: loadedPage,
      isLoading: false,
      error: null,
      refetch: refetchPageMock,
    });
    const ensure = vi
      .fn()
      .mockResolvedValue({ page: ensuredPage(), created: true });
    mutateAsyncMock.mockResolvedValue({
      ...makePage("New"),
      revision: "rev-f",
    });

    const { result, rerender } = renderHook(
      ({ path }: { path: string }) => usePageEditor(path, { ensure }),
      { initialProps: { path: "journals/2026-08-05.md" } },
    );

    expect(result.current.title).toBe("2026-08-05");

    usePageMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: notFoundError(),
      refetch: refetchPageMock,
    });
    rerender({ path: "journals/2026-08-06.md" });

    expect(result.current.isDraft).toBe(true);
    expect(result.current.title).toBe("");
    expect(result.current.error).toBeNull();

    act(() =>
      result.current.onSlateChange(paragraph("New"), astChangeEditor()),
    );
    await flushDraftSave();

    expect(ensure).toHaveBeenCalledTimes(1);
    const request = mutateAsyncMock.mock.calls[0][0];
    expect(request.body.body).toBe("New\n");
    expect(request.body.expected_revision).toBe("rev-e");
    expect(request.body.title).toBeUndefined();
    expect(result.current.title).toBe("2026-08-06");
  });

  it("drops a save that lands after the path changed into a draft", async () => {
    const pastPage = {
      ...makePage("Past body"),
      path: PAST_PATH,
      revision: "rev-past",
      meta: {
        ...makePage("Past body").meta,
        title: "2026-08-05",
        tags: ["diary"],
      },
    };
    usePageMock.mockImplementation((path: string) =>
      path === PAST_PATH
        ? {
            data: pastPage,
            isLoading: false,
            error: null,
            refetch: refetchPageMock,
          }
        : {
            data: undefined,
            isLoading: false,
            error: notFoundError(),
            refetch: refetchPageMock,
          },
    );
    const pending: Array<{
      request: { body: Record<string, unknown> };
      resolve: (page: MockPage) => void;
    }> = [];
    const mutateAsync = vi.fn(
      (request: { body: Record<string, unknown> }) =>
        new Promise<MockPage>((resolve) => {
          pending.push({ request, resolve });
        }),
    );
    useUpdatePageMock.mockImplementation(() => ({ mutateAsync }));
    const ensure = vi
      .fn()
      .mockResolvedValue({ page: ensuredPage(), created: true });

    const { result, rerender } = renderHook(
      ({ path }: { path: string }) =>
        usePageEditor(path, path === TODAY_PATH ? { ensure } : undefined),
      { initialProps: { path: PAST_PATH } },
    );

    act(() =>
      result.current.onSlateChange(paragraph("Past edit"), astChangeEditor()),
    );
    act(() => vi.advanceTimersByTime(1500));
    expect(pending).toHaveLength(1);

    // Move to the unwritten day while the past page's save is still in flight.
    rerender({ path: TODAY_PATH });
    expect(result.current.isDraft).toBe(true);

    await act(async () => {
      pending[0].resolve({
        ...pastPage,
        body: "Past edit\n",
        revision: "rev-past2",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    // The draft's lifecycle must be intact: its first save carries the typed
    // body and no metadata, so the template ensure just wrote is not wiped.
    act(() =>
      result.current.onSlateChange(paragraph("Today"), astChangeEditor()),
    );
    await flushDraftSave();

    expect(ensure).toHaveBeenCalledTimes(1);
    expect(pending).toHaveLength(2);
    const request = pending[1].request;
    expect(request.body.expected_revision).toBe("rev-e");
    expect(request.body.body).toBe("Today\n");
    expect(request.body.title).toBeUndefined();
    expect(request.body.tags).toBeUndefined();
    expect(result.current.title).toBe("2026-08-06");
    expect(result.current.tags).toEqual(["journal"]);
  });

  it("flushes a pending draft save to the page it was typed on", async () => {
    const pastPage = {
      ...makePage("Past body"),
      path: PAST_PATH,
      revision: "rev-past",
      meta: {
        ...makePage("Past body").meta,
        title: "2026-08-05",
        tags: ["diary"],
      },
    };
    usePageMock.mockImplementation((path: string) =>
      path === PAST_PATH
        ? {
            data: pastPage,
            isLoading: false,
            error: null,
            refetch: refetchPageMock,
          }
        : {
            data: undefined,
            isLoading: false,
            error: notFoundError(),
            refetch: refetchPageMock,
          },
    );
    const ensure = vi
      .fn()
      .mockResolvedValue({ page: ensuredPage(), created: true });
    mutateAsyncMock.mockResolvedValue({
      ...makePage("Today"),
      revision: "rev-f",
    });

    const { result, rerender } = renderHook(
      ({ path }: { path: string }) =>
        usePageEditor(path, path === TODAY_PATH ? { ensure } : undefined),
      { initialProps: { path: TODAY_PATH } },
    );
    expect(result.current.isDraft).toBe(true);

    act(() =>
      result.current.onSlateChange(paragraph("Today"), astChangeEditor()),
    );
    // Leave for a past date inside the debounce window. The flush belongs to
    // the draft, so it must still ensure and write to today's canonical path.
    rerender({ path: PAST_PATH });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(ensure).toHaveBeenCalledTimes(1);
    expect(mutateAsyncMock).toHaveBeenCalledTimes(1);
    const flushed = mutateAsyncMock.mock.calls[0][0];
    expect(flushed.params.path.path).toBe(CANONICAL_TODAY_PATH);
    expect(flushed.body.expected_revision).toBe("rev-e");
    expect(flushed.body.body).toBe("Today\n");

    // That completion must leave the past page's baseline alone.
    expect(result.current.title).toBe("2026-08-05");
    act(() =>
      result.current.onSlateChange(paragraph("Past edit"), astChangeEditor()),
    );
    act(() => vi.advanceTimersByTime(1500));

    expect(mutateAsyncMock).toHaveBeenCalledTimes(2);
    const second = mutateAsyncMock.mock.calls[1][0];
    expect(second.params.path.path).toBe(PAST_PATH);
    expect(second.body.expected_revision).toBe("rev-past");
    expect(second.body.body).toBe("Past edit\n");
    expect(second.body.title).toBeUndefined();
  });

  it("adopts a cached page that arrives in the same render as a path change", () => {
    const pageA = {
      ...makePage("Old body"),
      path: "journals/2026-08-05.md",
      revision: "rev-a2",
      meta: { ...makePage("Old body").meta, title: "2026-08-05" },
    };
    const pageB = {
      ...makePage("Today body"),
      path: "journals/2026-08-06.md",
      revision: "rev-b",
      meta: { ...makePage("Today body").meta, title: "2026-08-06" },
    };
    usePageMock.mockImplementation((path: string) => ({
      data: path === "journals/2026-08-05.md" ? pageA : pageB,
      isLoading: false,
      error: null,
      refetch: refetchPageMock,
    }));
    const ensure = vi.fn();

    const { result, rerender } = renderHook(
      ({ path }: { path: string }) => usePageEditor(path, { ensure }),
      { initialProps: { path: "journals/2026-08-05.md" } },
    );

    expect(result.current.title).toBe("2026-08-05");

    rerender({ path: "journals/2026-08-06.md" });

    expect(result.current.title).toBe("2026-08-06");
    expect(result.current.isDraft).toBe(false);
    expect(result.current.bodyMarkdown).toBe("Today body\n");
    expect(ensure).not.toHaveBeenCalled();
  });

  it("promotes a saved draft to its canonical path without resetting documentKey, editorRevision, or loading state", async () => {
    let canonicalLoaded: ReturnType<typeof makePage> | undefined;
    usePageMock.mockImplementation((path: string) => {
      if (path === CANONICAL_TODAY_PATH) {
        return {
          data: canonicalLoaded,
          isLoading: canonicalLoaded === undefined,
          error: null,
          refetch: refetchPageMock,
        };
      }
      return {
        data: undefined,
        isLoading: false,
        error: { status: 404, error: "not found" },
        refetch: refetchPageMock,
      };
    });
    const ensure = vi
      .fn()
      .mockResolvedValue({ page: ensuredPage(), created: true });
    mutateAsyncMock.mockResolvedValue({
      ...makePage("Draft text"),
      path: CANONICAL_TODAY_PATH,
      revision: "rev-f",
    });

    const { result, rerender } = renderHook(
      ({ path }: { path: string }) =>
        usePageEditor(path, path === TODAY_PATH ? { ensure } : undefined),
      { initialProps: { path: TODAY_PATH } },
    );
    const initialDocumentKey = result.current.documentKey;
    const initialRevision = result.current.editorRevision;

    act(() =>
      result.current.onSlateChange(paragraph("Draft text"), astChangeEditor()),
    );
    await flushDraftSave();

    expect(result.current.ensuredPath).toBe(CANONICAL_TODAY_PATH);
    expect(result.current.promotedPath).toBe(CANONICAL_TODAY_PATH);

    // Promote path before the canonical GET settles.
    rerender({ path: CANONICAL_TODAY_PATH });
    expect(result.current.documentKey).toBe(initialDocumentKey);
    expect(result.current.editorRevision).toBe(initialRevision);
    expect(result.current.isLoading).toBe(false);
    expect(result.current.isEditorSynchronized).toBe(true);
    expect(result.current.editorValue).toEqual(paragraph("Draft text"));

    // Resolve the canonical GET with the matching saved body.
    canonicalLoaded = {
      ...makePage("Draft text"),
      path: CANONICAL_TODAY_PATH,
      revision: "rev-f",
    };
    rerender({ path: CANONICAL_TODAY_PATH });
    expect(result.current.documentKey).toBe(initialDocumentKey);
    expect(result.current.editorRevision).toBe(initialRevision);
    expect(result.current.ensuredPath).toBeNull();
    expect(result.current.promotedPath).toBeNull();

    // Switching back to the draft path afterward is a real page change and gets a new key.
    rerender({ path: TODAY_PATH });
    expect(result.current.documentKey).not.toBe(initialDocumentKey);
    expect(result.current.editorRevision).toBe(initialRevision + 1);
  });
});

describe("usePageEditor error exposure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useUpdatePageMock.mockReturnValue({ mutateAsync: mutateAsyncMock });
  });

  it("reports pageNotFound for a 404 page query error", () => {
    usePageMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: { status: 404, error: "page not found" },
      refetch: refetchPageMock,
    });

    const { result } = renderHook(() => usePageEditor("notes/gone.md"));

    expect(result.current.pageNotFound).toBe(true);
    expect(result.current.error).toEqual({
      status: 404,
      error: "page not found",
    });
  });

  it("does not report pageNotFound for other page query errors", () => {
    usePageMock.mockReturnValue({
      data: undefined,
      isLoading: false,
      error: { status: 500, error: "index unavailable" },
      refetch: refetchPageMock,
    });

    const { result } = renderHook(() => usePageEditor("notes/present.md"));

    expect(result.current.pageNotFound).toBe(false);
    expect(result.current.error).toEqual({
      status: 500,
      error: "index unavailable",
    });
  });
});
