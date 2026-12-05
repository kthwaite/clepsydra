import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { type ReactNode, useEffect, useState } from "react";
import { createEditor, type Descendant, type Editor } from "slate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "./FolioProperties.mock";

const { editorLifecycle } = vi.hoisted(() => ({
  editorLifecycle: {
    mounts: 0,
    unmounts: 0,
    saveNow: undefined as (() => Promise<void> | void) | undefined,
  },
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children: ReactNode }) => (
    <a href="/archive">{children}</a>
  ),
  useBlocker: () => ({ status: "idle" as const }),
  useLocation: () => ({ pathname: "/workspace" }),
  useNavigate: () => vi.fn(),
  useRouter: () => ({
    history: {
      back: vi.fn(),
      replace: vi.fn(),
      canGoBack: () => false,
      location: { href: "/workspace", state: {} },
    },
  }),
  useRouterState: ({
    select,
  }: {
    select: (s: {
      matches: Array<{ staticData?: { codexView?: string } }>;
    }) => unknown;
  }) => select({ matches: [{ staticData: { codexView: "workspace" } }] }),
}));

vi.mock("#/components/calendar/FolioCalendarSection", () => ({
  FolioCalendarSection: () => null,
}));
vi.mock("#/components/codex/JournalMeta", () => ({
  JournalMeta: () => null,
  AiJournalMeta: () => null,
}));
vi.mock("#/components/codex/useEmbedTocExpander", () => ({
  useEmbedTocExpander: () => undefined,
}));
vi.mock("#/components/codex/ReadingProgressContext", () => ({
  useReadingProgress: () => ({ setProgress: vi.fn() }),
  useSetReadingProgress: () => vi.fn(),
}));
vi.mock("#/components/codex/useCollapsibleRail", () => ({
  useCollapsibleRail: () => ({
    collapsed: true,
    width: 240,
    toggle: vi.fn(),
    onResizeStart: vi.fn(),
  }),
}));
vi.mock("#/components/codex/useScrollSpy", () => ({
  useScrollSpy: () => ({ activeIndex: -1, scrollTo: vi.fn() }),
}));
vi.mock("#/hooks/useMobileLayout", () => ({
  useMobileLayout: () => false,
}));
vi.mock("#/hooks/useOnlineStatus", () => ({
  useOnlineStatus: () => true,
}));
vi.mock("#/lib/useProjects", () => ({ useProjects: () => [] }));
vi.mock("#/api/index", () => ({
  useBacklinks: () => ({ data: [] }),
  useUnlinkedMentions: () => ({ data: [] }),
  useOutlinks: () => ({ data: [] }),
  useSimilar: () => ({ data: [] }),
  useTags: () => ({ data: [] }),
  useTagSuggestions: () => ({
    data: [],
    isFetching: false,
    error: null,
    refetch: vi.fn(),
  }),
}));
vi.mock("#/api/attachments", async (importOriginal) => ({
  ...(await importOriginal()),
  useAttachments: () => ({ data: [] }),
  useUploadAttachment: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("#/api/encryption", () => ({
  useEncryptionConfig: () => ({
    data: { initialized: false, wrapped_identity: null },
    isPending: false,
    error: null,
  }),
}));
vi.mock("#/crypto/EncryptionProvider", () => ({
  useOptionalEncryptionStatus: () => null,
  useOptionalEncryptionActions: () => null,
  useEncryptionActions: () => ({
    unlockWithPassword: vi.fn(),
    unlockWithImportedIdentity: vi.fn(),
  }),
}));

vi.mock("#/editor/SlateEditor", () => ({
  SlateEditor: ({
    initialValue,
    onChange,
    onSaveNow,
  }: {
    initialValue: Descendant[];
    onChange: (value: Descendant[], editor: Editor) => void;
    onSaveNow: () => void;
  }) => {
    const initialText =
      (initialValue[0] as { children?: Array<{ text?: string }> } | undefined)
        ?.children?.[0]?.text ?? "";
    const [text, setText] = useState(initialText);

    editorLifecycle.saveNow = onSaveNow;

    useEffect(() => {
      editorLifecycle.mounts += 1;
      return () => {
        editorLifecycle.unmounts += 1;
      };
    }, []);

    return (
      <>
        <textarea
          aria-label="Journal body"
          value={text}
          onChange={(event) => {
            const next = event.target.value;
            setText(next);
            const fakeEditor = createEditor();
            fakeEditor.operations = [
              { type: "insert_text", path: [0, 0], offset: 0, text: next },
            ];
            onChange(
              [{ type: "paragraph", children: [{ text: next }] } as Descendant],
              fakeEditor,
            );
          }}
        />
        <button type="button" onClick={() => void onSaveNow()}>
          Save now
        </button>
      </>
    );
  },
}));

import { fetchClient } from "#/api/client";
import { TabContent } from "#/components/TabContent";
import {
  aiJournalDateFromPath,
  journalDateFromPath,
  todayAiJournalPath,
  todayJournalPath,
} from "#/lib/journal";
import { useWorkspaceStore } from "#/store/workspace";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeJournalDetail(
  path: string,
  dateKey: string,
  kind: "JOURNAL" | "AI_JOURNAL",
  revision: string,
  body: string,
) {
  return {
    path,
    canonical_name: dateKey,
    revision,
    body,
    kind,
    inferred: true,
    readonly: false,
    encrypted: false,
    project: null,
    computed_tags: [kind === "JOURNAL" ? "journal" : "ai_journal"],
    meta: {
      id: "019fc7fc-5ceb-7cd1-a312-e03266ff3f62",
      title: dateKey,
      tags: [],
      aliases: [],
      attachments: [],
      created_at: `${dateKey}T08:00:00Z`,
      updated_at: `${dateKey}T08:00:00Z`,
    },
  };
}

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

describe("today's journal draft promotion", () => {
  beforeEach(() => {
    editorLifecycle.mounts = 0;
    editorLifecycle.unmounts = 0;
    editorLifecycle.saveNow = undefined;
    useWorkspaceStore.setState({
      tabs: [],
      activeTabId: null,
      openHistory: [],
      quires: {},
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("keeps the writing area mounted, focused, and with its caret intact across the first save", async () => {
    const draftPath = todayJournalPath();
    const dateKey = journalDateFromPath(draftPath) ?? "2026-12-05";
    const compact = dateKey.replaceAll("-", "");
    const canonicalPath = `journals/${compact}.${dateKey}.Ab12Cd34.md`;

    let storedPage: ReturnType<typeof makeJournalDetail> | null = null;
    let putCount = 0;
    let postCount = 0;
    const firstPutGate = deferred<void>();
    const canonicalGetGate = deferred<void>();
    const todayRefetchAfterEnsure = deferred<void>();

    vi.spyOn(fetchClient, "GET").mockImplementation((async (
      route: string,
      init?: { params?: { path?: { path?: string } } },
    ) => {
      if (route === "/api/vault/journal/today") {
        if (!storedPage) {
          return {
            data: undefined,
            error: { error: "not found", status: 404 },
            response: new Response(null, { status: 404 }),
          };
        }
        const snapshot = { ...storedPage, carried_forward: [] };
        todayRefetchAfterEnsure.resolve();
        return {
          data: snapshot,
          error: undefined,
          response: new Response(null, { status: 200 }),
        };
      }
      if (route === "/api/vault/pages/{path}") {
        const requestedPath = init?.params?.path?.path;
        if (storedPage && requestedPath === storedPage.path) {
          await canonicalGetGate.promise;
          return {
            data: storedPage,
            error: undefined,
            response: new Response(null, { status: 200 }),
          };
        }
        return {
          data: undefined,
          error: { error: "not found", status: 404 },
          response: new Response(null, { status: 404 }),
        };
      }
      return {
        data: undefined,
        error: { error: `unexpected GET ${route}`, status: 500 },
        response: new Response(null, { status: 500 }),
      };
    }) as never);

    vi.spyOn(fetchClient, "POST").mockImplementation((async (route: string) => {
      if (route === "/api/vault/journal/today") {
        postCount += 1;
        storedPage = makeJournalDetail(
          canonicalPath,
          dateKey,
          "JOURNAL",
          "rev-1",
          "",
        );
        return {
          data: storedPage,
          error: undefined,
          response: new Response(null, { status: 201 }),
        };
      }
      return {
        data: undefined,
        error: { error: `unexpected POST ${route}`, status: 500 },
        response: new Response(null, { status: 500 }),
      };
    }) as never);

    const putBodies: Array<{
      path?: string;
      revision?: string;
      body?: string;
    }> = [];
    vi.spyOn(fetchClient, "PUT").mockImplementation((async (
      route: string,
      init?: {
        params?: { path?: { path?: string } };
        body?: { expected_revision?: string; body?: string };
      },
    ) => {
      if (route === "/api/vault/pages/{path}") {
        putCount += 1;
        if (putCount === 1) {
          await firstPutGate.promise;
        }
        const nextRevision = `rev-${putCount + 1}`;
        const bodyText = init?.body?.body ?? storedPage?.body ?? "";
        putBodies.push({
          path: init?.params?.path?.path,
          revision: init?.body?.expected_revision,
          body: bodyText,
        });
        storedPage = makeJournalDetail(
          canonicalPath,
          dateKey,
          "JOURNAL",
          nextRevision,
          bodyText,
        );
        return {
          data: storedPage,
          error: undefined,
          response: new Response(null, { status: 200 }),
        };
      }
      return {
        data: undefined,
        error: { error: `unexpected PUT ${route}`, status: 500 },
        response: new Response(null, { status: 500 }),
      };
    }) as never);

    useWorkspaceStore.setState({
      tabs: [{ id: "t1", type: "page", path: draftPath, label: dateKey }],
      activeTabId: "t1",
    });

    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <TabContent />
      </QueryClientProvider>,
    );

    const textarea = (await screen.findByRole("textbox", {
      name: "Journal body",
    })) as HTMLTextAreaElement;
    textarea.focus();
    fireEvent.change(textarea, { target: { value: "Morning note" } });
    textarea.setSelectionRange(7, 7);
    expect(document.activeElement).toBe(textarea);
    expect(editorLifecycle.mounts).toBe(1);
    expect(editorLifecycle.unmounts).toBe(0);

    // Trigger the first save without moving focus out of the textarea.
    act(() => {
      void editorLifecycle.saveNow?.();
    });

    // Wait for POST /journal/today AND the invalidated GET /journal/today
    // refetch to resolve while PUT /pages/{canonical} is STILL in flight.
    await todayRefetchAfterEnsure.promise;
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByText(/Fetching today’s journal/i)).toBeNull();
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(7);
    expect(editorLifecycle.unmounts).toBe(0);

    // Finish PUT /pages/{canonical}; the tab promotes while GET /pages/{canonical}
    // is still loading.
    await act(async () => {
      firstPutGate.resolve();
    });

    await waitFor(() => {
      expect(useWorkspaceStore.getState().tabs[0]?.path).toBe(canonicalPath);
    });

    expect(screen.queryByText(/Fetching /i)).toBeNull();
    expect(screen.getByRole("textbox", { name: "Journal body" })).toBe(
      textarea,
    );
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(7);
    expect(editorLifecycle.mounts).toBe(1);
    expect(editorLifecycle.unmounts).toBe(0);

    // Finish GET /pages/{canonical}; the server sync must not remount the editor.
    await act(async () => {
      canonicalGetGate.resolve();
    });
    await waitFor(() => {
      expect(useWorkspaceStore.getState().tabs[0]?.pageId).toBe(
        "019fc7fc-5ceb-7cd1-a312-e03266ff3f62",
      );
    });

    expect(screen.getByRole("textbox", { name: "Journal body" })).toBe(
      textarea,
    );
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(7);
    expect(editorLifecycle.mounts).toBe(1);
    expect(editorLifecycle.unmounts).toBe(0);

    // Subsequent edits save directly to the canonical path with rev-2 and no second POST.
    fireEvent.change(textarea, { target: { value: "Morning note continued" } });
    textarea.setSelectionRange(22, 22);
    await act(async () => {
      await editorLifecycle.saveNow?.();
    });

    await waitFor(() => {
      expect(putBodies).toHaveLength(2);
    });
    expect(postCount).toBe(1);
    expect(putBodies[0]).toEqual({
      path: canonicalPath,
      revision: "rev-1",
      body: "Morning note\n",
    });
    expect(putBodies[1]).toEqual({
      path: canonicalPath,
      revision: "rev-2",
      body: "Morning note continued\n",
    });
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(22);
    expect(editorLifecycle.mounts).toBe(1);
    expect(editorLifecycle.unmounts).toBe(0);

    // Navigating the same tab to another day via regular updateTabPath still remounts.
    act(() => {
      useWorkspaceStore
        .getState()
        .updateTabPath("t1", "journals/2026-01-01.md", "2026-01-01");
    });
    expect(editorLifecycle.unmounts).toBe(1);
  });

  it("preserves focus and mount across first save for today's AI journal too", async () => {
    const draftPath = todayAiJournalPath();
    const dateKey = aiJournalDateFromPath(draftPath) ?? "2026-12-05";
    const compact = dateKey.replaceAll("-", "");
    const canonicalPath = `ai-journals/${compact}.${dateKey}.Xy98Zw76.md`;

    let storedPage: ReturnType<typeof makeJournalDetail> | null = null;

    vi.spyOn(fetchClient, "GET").mockImplementation((async (
      route: string,
      init?: { params?: { path?: { path?: string } } },
    ) => {
      if (route === "/api/vault/ai-journal/today") {
        if (!storedPage) {
          return {
            data: undefined,
            error: { error: "not found", status: 404 },
            response: new Response(null, { status: 404 }),
          };
        }
        return {
          data: storedPage,
          error: undefined,
          response: new Response(null, { status: 200 }),
        };
      }
      if (route === "/api/vault/pages/{path}") {
        if (storedPage && init?.params?.path?.path === storedPage.path) {
          return {
            data: storedPage,
            error: undefined,
            response: new Response(null, { status: 200 }),
          };
        }
        return {
          data: undefined,
          error: { error: "not found", status: 404 },
          response: new Response(null, { status: 404 }),
        };
      }
      return {
        data: undefined,
        error: { error: `unexpected GET ${route}`, status: 500 },
        response: new Response(null, { status: 500 }),
      };
    }) as never);

    vi.spyOn(fetchClient, "POST").mockImplementation((async (route: string) => {
      if (route === "/api/vault/ai-journal/today") {
        storedPage = makeJournalDetail(
          canonicalPath,
          dateKey,
          "AI_JOURNAL",
          "rev-1",
          "",
        );
        return {
          data: storedPage,
          error: undefined,
          response: new Response(null, { status: 201 }),
        };
      }
      return {
        data: undefined,
        error: { error: `unexpected POST ${route}`, status: 500 },
        response: new Response(null, { status: 500 }),
      };
    }) as never);

    vi.spyOn(fetchClient, "PUT").mockImplementation((async (
      _route: string,
      init?: { body?: { body?: string } },
    ) => {
      storedPage = makeJournalDetail(
        canonicalPath,
        dateKey,
        "AI_JOURNAL",
        "rev-2",
        init?.body?.body ?? "",
      );
      return {
        data: storedPage,
        error: undefined,
        response: new Response(null, { status: 200 }),
      };
    }) as never);

    useWorkspaceStore.setState({
      tabs: [{ id: "t1", type: "page", path: draftPath, label: dateKey }],
      activeTabId: "t1",
    });

    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <TabContent />
      </QueryClientProvider>,
    );

    const textarea = (await screen.findByRole("textbox", {
      name: "Journal body",
    })) as HTMLTextAreaElement;
    textarea.focus();
    fireEvent.change(textarea, { target: { value: "Agent log" } });
    textarea.setSelectionRange(9, 9);
    await act(async () => {
      await editorLifecycle.saveNow?.();
    });

    await waitFor(() => {
      expect(useWorkspaceStore.getState().tabs[0]?.path).toBe(canonicalPath);
    });
    await waitFor(() => {
      expect(useWorkspaceStore.getState().tabs[0]?.pageId).toBe(
        "019fc7fc-5ceb-7cd1-a312-e03266ff3f62",
      );
    });

    expect(screen.getByRole("textbox", { name: "Journal body" })).toBe(
      textarea,
    );
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(9);
    expect(editorLifecycle.mounts).toBe(1);
    expect(editorLifecycle.unmounts).toBe(0);
  });

  it("keeps edits typed while the first save is in flight and persists them after promotion", async () => {
    const draftPath = todayJournalPath();
    const dateKey = journalDateFromPath(draftPath) ?? "2026-12-05";
    const compact = dateKey.replaceAll("-", "");
    const canonicalPath = `journals/${compact}.${dateKey}.Mn12Op34.md`;

    let storedPage: ReturnType<typeof makeJournalDetail> | null = null;
    const firstPutStarted = deferred<void>();
    const firstPutGate = deferred<void>();
    const putBodies: Array<{ revision?: string; body?: string }> = [];

    vi.spyOn(fetchClient, "GET").mockImplementation((async (
      route: string,
      init?: { params?: { path?: { path?: string } } },
    ) => {
      if (route === "/api/vault/journal/today") {
        if (!storedPage) {
          return {
            data: undefined,
            error: { error: "not found", status: 404 },
            response: new Response(null, { status: 404 }),
          };
        }
        return {
          data: { ...storedPage, carried_forward: [] },
          error: undefined,
          response: new Response(null, { status: 200 }),
        };
      }
      if (route === "/api/vault/pages/{path}") {
        if (storedPage && init?.params?.path?.path === storedPage.path) {
          return {
            data: storedPage,
            error: undefined,
            response: new Response(null, { status: 200 }),
          };
        }
        return {
          data: undefined,
          error: { error: "not found", status: 404 },
          response: new Response(null, { status: 404 }),
        };
      }
      return {
        data: undefined,
        error: { error: `unexpected GET ${route}`, status: 500 },
        response: new Response(null, { status: 500 }),
      };
    }) as never);

    vi.spyOn(fetchClient, "POST").mockImplementation((async () => {
      storedPage = makeJournalDetail(
        canonicalPath,
        dateKey,
        "JOURNAL",
        "rev-1",
        "",
      );
      return {
        data: storedPage,
        error: undefined,
        response: new Response(null, { status: 201 }),
      };
    }) as never);

    vi.spyOn(fetchClient, "PUT").mockImplementation((async (
      _route: string,
      init?: { body?: { expected_revision?: string; body?: string } },
    ) => {
      const attempt = putBodies.length + 1;
      if (attempt === 1) {
        firstPutStarted.resolve();
        await firstPutGate.promise;
      }
      const bodyText = init?.body?.body ?? "";
      putBodies.push({
        revision: init?.body?.expected_revision,
        body: bodyText,
      });
      storedPage = makeJournalDetail(
        canonicalPath,
        dateKey,
        "JOURNAL",
        `rev-${attempt + 1}`,
        bodyText,
      );
      return {
        data: storedPage,
        error: undefined,
        response: new Response(null, { status: 200 }),
      };
    }) as never);

    useWorkspaceStore.setState({
      tabs: [{ id: "t1", type: "page", path: draftPath, label: dateKey }],
      activeTabId: "t1",
    });

    const qc = createQueryClient();
    render(
      <QueryClientProvider client={qc}>
        <TabContent />
      </QueryClientProvider>,
    );

    const textarea = (await screen.findByRole("textbox", {
      name: "Journal body",
    })) as HTMLTextAreaElement;
    textarea.focus();
    fireEvent.change(textarea, { target: { value: "Hello" } });
    act(() => {
      void editorLifecycle.saveNow?.();
    });
    await firstPutStarted.promise;

    // Keep typing while the first PUT is still in flight.
    fireEvent.change(textarea, { target: { value: "Hello world" } });
    textarea.setSelectionRange(11, 11);

    await act(async () => {
      firstPutGate.resolve();
    });
    await waitFor(() => {
      expect(useWorkspaceStore.getState().tabs[0]?.path).toBe(canonicalPath);
    });
    await waitFor(() => {
      expect(useWorkspaceStore.getState().tabs[0]?.pageId).toBe(
        "019fc7fc-5ceb-7cd1-a312-e03266ff3f62",
      );
    });

    // The server's rev-2 ("Hello\n") GET must not clobber the dirty local edit,
    // and promotion must not flush the pending debounce early.
    expect(putBodies).toEqual([{ revision: "rev-1", body: "Hello\n" }]);
    expect(textarea.value).toBe("Hello world");
    expect(document.activeElement).toBe(textarea);
    expect(textarea.selectionStart).toBe(11);
    expect(editorLifecycle.mounts).toBe(1);
    expect(editorLifecycle.unmounts).toBe(0);

    await act(async () => {
      await editorLifecycle.saveNow?.();
    });
    expect(putBodies).toEqual([
      { revision: "rev-1", body: "Hello\n" },
      { revision: "rev-2", body: "Hello world\n" },
    ]);
    expect(editorLifecycle.unmounts).toBe(0);
  });
});
