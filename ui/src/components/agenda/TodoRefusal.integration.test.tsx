import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Toaster, toast } from "sonner";
import { afterEach, expect, it, vi } from "vitest";
import { useAgenda } from "#/api/tasks";
import { AgendaItemList } from "#/components/agenda/AgendaItemList";
import { AgendaTile } from "#/components/codex/AgendaTile";

const api = vi.hoisted(() => ({ GET: vi.fn(), PUT: vi.fn() }));
vi.mock("#/api/client", () => ({ fetchClient: api }));
vi.mock("#/hooks/useOpenTab", () => ({ useOpenTab: () => vi.fn() }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

afterEach(() => {
  toast.dismiss();
});

function DatedAgenda() {
  const agenda = useAgenda("2026-12-07");
  return <AgendaItemList items={agenda.data?.today ?? []} />;
}

it.each([
  ["Outstanding agenda", AgendaTile],
  ["Dated agenda", DatedAgenda],
] as const)(
  "%s shows a refusal and retries only at the refreshed offset",
  async (_, Surface) => {
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    let offset = 0;
    api.GET.mockImplementation(async (path: string) => {
      const row = {
        kind: "todo",
        content: "Buy hops",
        page_path: "brew.md",
        page_title: "Brew",
        span_start: offset,
        span_end: offset + 14,
        status: "todo",
        properties: {},
      };
      return {
        data:
          path === "/api/vault/tasks"
            ? { tasks: [row], total: 1 }
            : { today: [row], overdue: [], upcoming: [], undated: [] },
      };
    });
    api.PUT.mockReset()
      .mockImplementationOnce(async () => {
        offset = 17;
        return { error: { error: "Todo moved since it was listed" } };
      })
      .mockResolvedValue({ data: { status: "done" } });
    render(
      <QueryClientProvider client={client}>
        <Surface />
        <Toaster />
      </QueryClientProvider>,
    );
    await user.click(
      await screen.findByRole("button", { name: /mark todo done/i }),
    );
    expect(
      await screen.findByText("Todo moved since it was listed"),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: /mark todo done/i }),
      ).toBeEnabled(),
    );
    expect(api.PUT).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: /mark todo done/i }));
    expect(api.PUT).toHaveBeenLastCalledWith("/api/vault/tasks/status", {
      body: {
        page_path: "brew.md",
        span_start: 17,
        expected_content: "Buy hops",
        expected_status: "todo",
        status: "done",
      },
    });
  },
);
