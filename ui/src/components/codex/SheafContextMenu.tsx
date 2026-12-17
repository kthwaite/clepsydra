import { Ellipsis } from "lucide-react";
import {
  type DOMAttributes,
  type FormEvent,
  type JSX,
  type ReactElement,
  useId,
  useState,
} from "react";
import { Button } from "#/components/ui/button";
import { Dialog } from "#/components/ui/dialog";
import { IconButton } from "#/components/ui/icon-button";
import {
  ContextMenuTrigger,
  Menu,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
  SubmenuTrigger,
} from "#/components/ui/menu";
import { TextField } from "#/components/ui/text-field";
import { QUIRE_COLORS, quireColorVar } from "#/store/quires";
import { useUiStore } from "#/store/ui";
import { useWorkspaceStore } from "#/store/workspace";

export type MenuTarget =
  | { kind: "tab"; tabId: string }
  | { kind: "quire"; quireId: string };

export interface SheafContextMenuProps {
  target: MenuTarget;
  children: ReactElement<DOMAttributes<HTMLElement>, string>;
}

type NamingAction =
  | { kind: "create"; tabId: string; draft: string }
  | { kind: "rename"; quireId: string; draft: string }
  | null;

export function SheafContextMenu({
  target,
  children,
}: SheafContextMenuProps): JSX.Element {
  const tabs = useWorkspaceStore((state) => state.tabs);
  const quires = useWorkspaceStore((state) => state.quires);
  const [namingAction, setNamingAction] = useState<NamingAction>(null);
  const [confirmingCloseAll, setConfirmingCloseAll] = useState(false);
  const namingFormId = useId();

  const tab =
    target.kind === "tab"
      ? tabs.find((candidate) => candidate.id === target.tabId)
      : undefined;
  const quire = target.kind === "quire" ? quires[target.quireId] : undefined;

  const handleRootAction = (key: React.Key) => {
    if (key === "saved-quires") {
      useUiStore.getState().openSavedQuires({ kind: "picker" });
      return;
    }
    if (key === "save-quire" || key === "update-saved-quire") {
      const quireId = target.kind === "quire" ? target.quireId : tab?.quireId;
      if (quireId) {
        useUiStore.getState().openSavedQuires({
          kind: key === "save-quire" ? "save" : "update",
          quireId,
        });
      }
      return;
    }
    if (key === "show-all-tabs") {
      useUiStore.getState().setTabGridOpen(true);
      return;
    }
    const state = useWorkspaceStore.getState();

    if (target.kind === "tab") {
      const currentTab = state.tabs.find(
        (candidate) => candidate.id === target.tabId,
      );
      if (!currentTab) return;

      switch (key) {
        case "close":
          state.closeTab(target.tabId);
          break;
        case "close-others":
          state.closeOtherTabs(target.tabId);
          break;
        case "close-all":
          setConfirmingCloseAll(true);
          break;
        case "new-quire":
          setNamingAction({ kind: "create", tabId: target.tabId, draft: "" });
          break;
        case "remove-from-quire":
          state.removeTabFromQuire(target.tabId);
          break;
      }
      return;
    }

    const currentQuire = state.quires[target.quireId];
    if (!currentQuire) return;

    switch (key) {
      case "rename":
        setNamingAction({
          kind: "rename",
          quireId: target.quireId,
          draft: currentQuire.name,
        });
        break;
      case "toggle-collapse":
        state.toggleQuireCollapse(target.quireId);
        break;
      case "ungroup":
        state.ungroupQuire(target.quireId);
        break;
      case "close-quire":
        state.closeQuireTabs(target.quireId);
        break;
      case "close-all":
        setConfirmingCloseAll(true);
        break;
    }
  };

  const handleAddToQuire = (key: React.Key) => {
    const state = useWorkspaceStore.getState();
    if (target.kind !== "tab" || typeof key !== "string") return;

    const currentTab = state.tabs.find(
      (candidate) => candidate.id === target.tabId,
    );
    if (!currentTab || !state.quires[key]) return;

    state.addTabsToQuire([target.tabId], key);
  };

  const handleColorAction = (key: React.Key) => {
    const state = useWorkspaceStore.getState();
    if (target.kind !== "quire" || !state.quires[target.quireId]) return;

    const color = QUIRE_COLORS.find((candidate) => candidate === key);
    if (!color) return;

    state.recolorQuire(target.quireId, color);
  };

  const updateNamingDraft = (draft: string) => {
    setNamingAction((current) => (current ? { ...current, draft } : null));
  };

  const commitNamingAction = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!namingAction) return;

    const name = namingAction.draft.trim();
    if (!name) return;

    const state = useWorkspaceStore.getState();
    if (namingAction.kind === "create") {
      if (state.tabs.some((candidate) => candidate.id === namingAction.tabId)) {
        state.createQuire([namingAction.tabId], name);
      }
    } else if (state.quires[namingAction.quireId]) {
      state.renameQuire(namingAction.quireId, name);
    }

    setNamingAction(null);
  };

  const otherQuires = tab
    ? Object.values(quires).filter((candidate) => candidate.id !== tab.quireId)
    : [];

  let menu: JSX.Element | null = null;
  if (tab) {
    menu = (
      <ContextMenuTrigger>
        {children}
        <Menu
          className="w-[220px]"
          aria-label="sheaf context menu"
          onAction={handleRootAction}
        >
          <MenuItem id="show-all-tabs">Show all tabs</MenuItem>
          <MenuItem id="saved-quires">Saved quires…</MenuItem>
          {tab.quireId && <MenuItem id="save-quire">Save quire…</MenuItem>}
          {tab.quireId && quires[tab.quireId]?.savedId && (
            <MenuItem id="update-saved-quire">Update saved quire</MenuItem>
          )}
          <MenuSeparator />
          <MenuItem id="close">Close</MenuItem>
          <MenuItem id="close-others">Close others</MenuItem>
          <MenuItem id="close-all">Close all</MenuItem>
          <MenuSeparator />
          <MenuItem id="new-quire">New quire…</MenuItem>
          {otherQuires.length > 0 && (
            <SubmenuTrigger>
              <MenuItem id="add-to-quire">Add to quire</MenuItem>
              <Menu aria-label="Add to quire" onAction={handleAddToQuire}>
                {otherQuires.map((candidate) => (
                  <MenuItem
                    key={candidate.id}
                    id={candidate.id}
                    swatch={quireColorVar(candidate.color)}
                  >
                    {candidate.name}
                  </MenuItem>
                ))}
              </Menu>
            </SubmenuTrigger>
          )}
          {tab.quireId && (
            <MenuItem id="remove-from-quire">Remove from quire</MenuItem>
          )}
        </Menu>
      </ContextMenuTrigger>
    );
  } else if (quire) {
    menu = (
      <ContextMenuTrigger>
        {children}
        <Menu
          className="w-[220px]"
          aria-label="sheaf context menu"
          onAction={handleRootAction}
        >
          <MenuItem id="show-all-tabs">Show all tabs</MenuItem>
          <MenuItem id="saved-quires">Saved quires…</MenuItem>
          <MenuItem id="save-quire">Save quire…</MenuItem>
          {quire.savedId && (
            <MenuItem id="update-saved-quire">Update saved quire</MenuItem>
          )}
          <MenuSeparator />
          <MenuItem id="rename">Rename…</MenuItem>
          <SubmenuTrigger>
            <MenuItem id="color">Colour</MenuItem>
            <Menu
              aria-label="Colour"
              selectionMode="single"
              selectedKeys={new Set([quire.color])}
              onAction={handleColorAction}
            >
              {QUIRE_COLORS.map((color) => (
                <MenuItem key={color} id={color} swatch={quireColorVar(color)}>
                  {color.charAt(0).toUpperCase() + color.slice(1)}
                </MenuItem>
              ))}
            </Menu>
          </SubmenuTrigger>
          <MenuItem id="toggle-collapse">
            {quire.collapsed ? "Expand" : "Collapse"}
          </MenuItem>
          <MenuSeparator />
          <MenuItem id="ungroup">Ungroup</MenuItem>
          <MenuItem id="close-quire" variant="destructive">
            Close quire
          </MenuItem>
          <MenuItem id="close-all">Close all tabs</MenuItem>
        </Menu>
      </ContextMenuTrigger>
    );
  }

  return (
    <>
      {menu ?? children}
      {namingAction && (
        <Dialog
          isOpen
          onOpenChange={(isOpen) => {
            if (!isOpen) setNamingAction(null);
          }}
          title={namingAction.kind === "create" ? "New quire" : "Rename quire"}
          size="sm"
          footer={
            <>
              <Button type="button" onPress={() => setNamingAction(null)}>
                Cancel
              </Button>
              <Button
                type="submit"
                form={namingFormId}
                variant="primary"
                isDisabled={!namingAction.draft.trim()}
              >
                {namingAction.kind === "create" ? "Create" : "Rename"}
              </Button>
            </>
          }
        >
          <form id={namingFormId} onSubmit={commitNamingAction}>
            <TextField
              label="Quire name"
              value={namingAction.draft}
              onChange={updateNamingDraft}
              autoFocus
            />
          </form>
        </Dialog>
      )}
      {confirmingCloseAll && (
        <ConfirmCloseAll onClose={() => setConfirmingCloseAll(false)} />
      )}
    </>
  );
}

export function PageActionsMenu() {
  const hasTabs = useWorkspaceStore((state) => state.tabs.length > 0);
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <MenuTrigger>
        <IconButton aria-label="Page actions" className="size-8 text-ink">
          <Ellipsis aria-hidden />
        </IconButton>
        <Menu
          aria-label="Page actions"
          onAction={(key) => {
            if (key === "saved-quires") {
              useUiStore.getState().openSavedQuires({ kind: "picker" });
            } else if (key === "close-all") {
              setConfirming(true);
            }
          }}
        >
          <MenuItem id="saved-quires">Saved quires…</MenuItem>
          <MenuItem id="close-all" isDisabled={!hasTabs}>
            Close all tabs
          </MenuItem>
        </Menu>
      </MenuTrigger>
      {confirming && <ConfirmCloseAll onClose={() => setConfirming(false)} />}
    </>
  );
}

function ConfirmCloseAll({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Close all tabs"
      size="sm"
      footer={
        <>
          <Button onPress={onClose}>Cancel</Button>
          <Button
            variant="danger"
            onPress={() => {
              useWorkspaceStore.getState().closeAllTabs();
              onClose();
            }}
          >
            Close all
          </Button>
        </>
      }
    >
      <p className="text-sm leading-[1.55] text-ink-2">
        This closes every tab and dissolves all quires.
      </p>
    </Dialog>
  );
}
