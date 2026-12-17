import { Network } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { usePageBaseProperties } from "#/api/bases";
import { useBacklinks } from "#/api/index";
import { usePage } from "#/api/pages";
import { PreviewBody } from "#/components/codex/PreviewBody";
import { duplicateTabLabels } from "#/components/codex/tab-preview";
import { Button } from "#/components/ui/button";
import { Dialog } from "#/components/ui/dialog";
import { useActivateTabWithFolioHistory } from "#/hooks/useFolioHistoryNavigation";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { runWorkspaceTransition, useWorkspaceStore } from "#/store/workspace";

const PagePreview = memo(function PagePreview({ path }: { path: string }) {
  const { data: page } = usePage(path);
  const { data: backlinks } = useBacklinks(path);
  const projection = usePageBaseProperties(page?.meta.id ?? "");
  return (
    <PreviewBody
      path={path}
      page={page}
      backlinks={backlinks}
      preview={projection.data?.preview}
      properties={projection.data?.properties}
      previewPending={projection.isPending}
      previewError={projection.isError}
      showTags={false}
    />
  );
});

function VisiblePagePreview({ path }: { path: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  useEffect(() => {
    if (visible || !host.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, [visible]);
  return (
    <div ref={host} className="h-52 overflow-hidden">
      {visible ? (
        <PagePreview path={path} />
      ) : (
        <p className="p-5 text-mute">{path}</p>
      )}
    </div>
  );
}

export function TabGrid({ onClose }: { onClose: () => void }) {
  const tabs = useWorkspaceStore((state) => state.tabs);
  const quires = useWorkspaceStore((state) => state.quires);
  const activeTabId = useWorkspaceStore((state) => state.activeTabId);
  const closeTabs = useWorkspaceStore((state) => state.closeTabs);
  const createQuire = useWorkspaceStore((state) => state.createQuire);
  const addTabsToQuire = useWorkspaceStore((state) => state.addTabsToQuire);
  const activateTab = useActivateTabWithFolioHistory();
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [name, setName] = useState("");
  const [targetQuire, setTargetQuire] = useState("");
  const doneButton = useRef<HTMLButtonElement>(null);
  const repeated = useMemo(() => duplicateTabLabels(tabs), [tabs]);
  const selectedTabs = tabs.filter((tab) => selection.has(tab.id));
  const selectedIds = selectedTabs.map((tab) => tab.id);
  const hasGraph = selectedTabs.some((tab) => tab.type === "graph");
  const canGroup = selectedIds.length > 0 && !hasGraph;
  const existingQuires = Object.values(quires);

  function toggleSelection(id: string) {
    setSelection((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function close(tabIds: readonly string[]) {
    // The pressed control may disappear or become disabled after closing.
    // Keep keyboard focus inside the dialog so Escape still works.
    doneButton.current?.focus();
    closeTabs(tabIds);
  }

  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="All tabs"
      description={`${tabs.length} open tabs, including collapsed quires.`}
      size="full"
      className="fixed inset-0 h-dvh max-h-none max-w-none bg-ground"
      footer={
        <Button ref={doneButton} variant="primary" onPress={onClose}>
          Done
        </Button>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <p role="status" className="mr-2 text-sm font-bold tabular-nums">
          {selectedIds.length} selected
        </p>
        <Button
          size="sm"
          isDisabled={tabs.length === 0}
          onPress={() => setSelection(new Set(tabs.map((tab) => tab.id)))}
        >
          Select all
        </Button>
        <Button
          size="sm"
          isDisabled={selectedIds.length === 0}
          onPress={() => {
            doneButton.current?.focus();
            setSelection(new Set());
          }}
        >
          Clear selection
        </Button>
        <Button
          size="sm"
          variant="danger"
          isDisabled={selectedIds.length === 0}
          onPress={() => close(selectedIds)}
        >
          Close selected
        </Button>
      </div>
      <div className="mb-5 flex flex-wrap items-end gap-4 border-b border-keyline pb-5">
        <form
          className="flex min-w-0 flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canGroup || !name.trim()) return;
            doneButton.current?.focus();
            createQuire(selectedIds, name.trim());
            setName("");
          }}
        >
          <label className="flex min-w-0 flex-col gap-1 text-sm font-[650]">
            New quire name
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className={cn(
                "h-[38px] min-w-0 border border-keyline bg-ground px-3 text-ink",
                FOCUS_RING_NATIVE,
              )}
            />
          </label>
          <Button type="submit" isDisabled={!canGroup || !name.trim()}>
            New quire
          </Button>
        </form>
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <label className="flex min-w-0 flex-col gap-1 text-sm font-[650]">
            Existing quire
            <select
              value={quires[targetQuire] ? targetQuire : ""}
              onChange={(event) => setTargetQuire(event.target.value)}
              disabled={existingQuires.length === 0}
              className={cn(
                "h-[38px] min-w-0 max-w-full border border-keyline bg-ground px-3 text-ink disabled:opacity-45",
                FOCUS_RING_NATIVE,
              )}
            >
              <option value="">Choose a quire</option>
              {existingQuires.map((quire) => (
                <option key={quire.id} value={quire.id}>
                  {quire.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            isDisabled={!canGroup || !quires[targetQuire]}
            onPress={() => addTabsToQuire(selectedIds, targetQuire)}
          >
            Add to quire
          </Button>
        </div>
      </div>
      {hasGraph && (
        <p className="mb-5 text-mute">
          Graph tabs cannot join a quire. Deselect them to group pages.
        </p>
      )}
      {tabs.length === 0 ? (
        <p className="py-12 text-center text-mute">No open tabs.</p>
      ) : (
        <ul className="grid list-none grid-cols-1 gap-4 p-0 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {tabs.map((tab) => {
            const active = tab.id === activeTabId;
            const label = tab.label || tab.path || "(untitled)";
            const name =
              repeated.has(tab.label) && tab.path
                ? `${label}, ${tab.path}`
                : label;
            return (
              <li
                key={tab.id}
                className={cn(
                  "flex min-w-0 flex-col justify-between border bg-ground",
                  selection.has(tab.id)
                    ? "border-ink outline-1 outline-ink"
                    : "border-rule",
                )}
              >
                <div className="group relative">
                  <div
                    inert
                    aria-hidden="true"
                    className="pointer-events-none select-none"
                  >
                    {tab.type === "page" && tab.path ? (
                      <VisiblePagePreview path={tab.path} />
                    ) : (
                      <div className="flex h-52 flex-col items-center justify-center gap-3 text-mute">
                        <Network size={48} />
                        <span>Graph</span>
                      </div>
                    )}
                  </div>
                  <div
                    className={cn(
                      "border-y border-rule px-4 py-2",
                      active ? "bg-ink text-ground" : "group-hover:bg-hover",
                    )}
                  >
                    <p className="truncate font-bold">{label}</p>
                    {name !== label && (
                      <p className="truncate text-xs">{tab.path}</p>
                    )}
                    <div
                      className={cn(
                        "flex min-h-5 gap-3 text-[13px]",
                        !active && "text-mute",
                      )}
                    >
                      {active && <span className="shrink-0">Active tab</span>}
                      {tab.quireId && quires[tab.quireId] && (
                        <span className="truncate">
                          {quires[tab.quireId].name}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Switch to ${name}`}
                    title={name}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "absolute inset-0 cursor-pointer",
                      FOCUS_RING_NATIVE,
                    )}
                    onClick={() =>
                      runWorkspaceTransition(() => {
                        activateTab(tab.id);
                        onClose();
                      })
                    }
                  />
                </div>
                <div className="flex items-center justify-between gap-2 py-1 pr-1 pl-4">
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={selection.has(tab.id)}
                      onChange={() => toggleSelection(tab.id)}
                      aria-label={`Select ${name}`}
                      className={cn("size-4 accent-ink", FOCUS_RING_NATIVE)}
                    />
                    Select
                  </label>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`Close ${name}`}
                    onPress={() => close([tab.id])}
                  >
                    Close
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Dialog>
  );
}
