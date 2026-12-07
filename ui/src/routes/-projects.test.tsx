import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { paths } from "#/api/schema";
import type { PageSummary } from "#/api/types";
import { validateGazetteerSearch } from "#/components/codex/gazetteer-filter";
import { Route as Gazetteer } from "#/routes/gazetteer";
import { Route as Project } from "#/routes/projects.$";

vi.mock("#/api/client", async () => {
  // The mock factory runs before static imports. Use a real client with an
  // absolute base URL so the Node Request constructor can reach our HTTP seam.
  const { default: createFetchClient } = await import("openapi-fetch");
  const { default: createClient } = await import("openapi-react-query");
  const fetchClient = createFetchClient<paths>({
    baseUrl: "http://localhost",
    fetch: (request) => fetch(request),
  });
  return { fetchClient, $api: createClient(fetchClient) };
});

afterEach(() => vi.unstubAllGlobals());

const slug = "field/atlas";
function page(kind: PageSummary["kind"], title: string, project = slug) {
  const path = `records/${title}.md`;
  return {
    id: path,
    path,
    title,
    project,
    kind,
    canonical_name: title,
    inferred: false,
    encrypted: false,
    tags: [],
    computed_tags: [],
    aliases: [],
  } satisfies PageSummary;
}

function openProject(
  pages: PageSummary[],
  options: { error?: boolean; body?: string; waitForIndex?: Promise<void> } = {},
) {
  vi.stubGlobal("fetch", async (request: Request) => {
    const url = new URL(request.url);
    const project = url.searchParams.get("project");
    const matches = pages.filter((p) => !project || p.project === project);
    const limit = Number(url.searchParams.get("limit") ?? matches.length);
    if (url.pathname === "/api/vault/pages") {
      await options.waitForIndex;
      if (options.error)
        return Response.json({ error: "Index unavailable" }, { status: 503 });
      return Response.json({
        items: matches.slice(0, limit),
        total: matches.length,
        offset: 0,
      });
    }
    if (url.pathname === "/api/vault/index/tags") return Response.json([]);
    if (url.pathname === "/api/vault/index/content-index") {
      return Response.json({
        items: matches.slice(0, limit).map((p) => ({
          ...p,
          description: "",
          links: [],
        })),
        total: matches.length,
        offset: 0,
      });
    }
    const detail = pages.find(
      (p) => `/api/vault/pages/${p.path}` === decodeURIComponent(url.pathname),
    );
    if (detail)
      return Response.json({ ...detail, meta: detail, body: options.body ?? "" });
    throw new Error(`Unexpected request: ${url}`);
  });
  const root = createRootRoute({ component: Outlet });
  const routeTree = root.addChildren([
    createRoute({
      getParentRoute: () => root,
      path: "/projects/$",
      component: Project.options.component,
    }),
    createRoute({
      getParentRoute: () => root,
      path: "/gazetteer",
      validateSearch: validateGazetteerSearch,
      component: Gazetteer.options.component,
    }),
    createRoute({ getParentRoute: () => root, path: "/pages/$" }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [`/projects/${slug}`] }),
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

it("reads the declaration's summary, groups its members, and round-trips the exact nested Gazetteer filter", async () => {
  const user = userEvent.setup();
  const router = openProject(
    [
      page("PROJECT", "Survey ledger"),
      page("NOTE", "Benchmarks"),
      page("TASK", "Calibrate instruments"),
      page("NOTE", "Parent only", "field"),
      page("PROJECT", "Same leaf", "other/atlas"),
    ],
    { body: "Measure the drift at each benchmark." },
  );
  expect(
    await screen.findByRole("heading", { level: 1, name: "Survey ledger" }),
  ).toBeVisible();
  expect(
    await screen.findByText("Measure the drift at each benchmark."),
  ).toBeVisible();
  expect(
    screen.getByRole("link", { name: /declaration in Folio/i }),
  ).toHaveAttribute("href", "/pages/records/Survey%20ledger.md");
  const notes = within(screen.getByRole("list", { name: "Note" }));
  const tasks = within(screen.getByRole("list", { name: "Task" }));
  expect(notes.getByRole("link", { name: "Benchmarks" })).toBeVisible();
  expect(tasks.getByRole("link", { name: "Calibrate instruments" })).toBeVisible();
  expect(screen.queryByText("Parent only")).toBeNull();
  expect(screen.queryByText("Same leaf")).toBeNull();

  await user.click(screen.getByRole("link", { name: /in Gazetteer/i }));
  expect(await screen.findByRole("heading", { name: "Gazetteer" })).toBeVisible();
  expect(router.state.location.search).toMatchObject({ project: slug });
  await user.click(screen.getByRole("link", { name: /project overview/i }));
  expect(await screen.findByRole("heading", { name: "Survey ledger" })).toBeVisible();
});

it("includes members beyond a single index page and every declaration of a shared slug", async () => {
  const pages = Array.from({ length: 120 }, (_, i) => page("NOTE", `Mark ${i + 1}`));
  openProject([...pages, page("PROJECT", "North survey"), page("PROJECT", "South survey")]);
  const notes = await screen.findByRole("list", { name: "Note" });
  expect(within(notes).getByRole("link", { name: "Mark 120" })).toBeVisible();
  const declarations = screen.getAllByRole("link", { name: /declaration in Folio/i });
  expect(declarations.map((link) => link.getAttribute("href"))).toEqual([
    "/pages/records/North%20survey.md",
    "/pages/records/South%20survey.md",
  ]);
});

it("waits for the index before reporting a missing project", async () => {
  let release!: () => void;
  const waitForIndex = new Promise<void>((resolve) => { release = resolve; });
  openProject([], { waitForIndex });
  expect(await screen.findByRole("status")).toHaveTextContent("Loading project pages");
  expect(screen.queryByText(/no pages declare/i)).toBeNull();
  release();
  expect(await screen.findByText(/no pages declare or belong/i)).toBeVisible();
});

it("never previews the body of a protected declaration", async () => {
  openProject([{ ...page("PROJECT", "Survey ledger"), encrypted: true }], {
    body: "Private coordinate list",
  });
  expect(await screen.findByText(/unlock its summary/i)).toBeVisible();
  expect(screen.queryByText("Private coordinate list")).toBeNull();
  expect(screen.getByRole("link", { name: /declaration in Folio/i })).toBeVisible();
});

it("keeps orphan members readable without inventing a declaration", async () => {
  openProject([page("NOTE", "Unclaimed")]);
  expect(await screen.findByText(/no Project page declares/i)).toBeVisible();
  expect(screen.getByRole("link", { name: "Unclaimed" })).toBeVisible();
  expect(screen.queryByRole("link", { name: /declaration in Folio/i })).toBeNull();
});

it("distinguishes a declared project without members from an unknown slug", async () => {
  openProject([page("PROJECT", "Survey ledger")]);
  expect(await screen.findByText(/no member pages/i)).toBeVisible();
  expect(screen.getByRole("link", { name: /declaration in Folio/i })).toBeVisible();
});

it("reports an unknown slug without suggesting it has a declaration", async () => {
  openProject([]);
  expect(await screen.findByText(/no pages declare or belong to this project/i)).toBeVisible();
  expect(screen.queryByRole("link", { name: /declaration in Folio/i })).toBeNull();
});

it("does not turn a failed index read into an empty project", async () => {
  openProject([], { error: true });
  expect(await screen.findByRole("alert")).toHaveTextContent("Index unavailable");
  expect(screen.queryByText(/no pages declare/i)).toBeNull();
});
