import { useIsMutating, useQueryClient } from "@tanstack/react-query";
import { Bookmark, Ellipsis } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";
import { $api } from "#/api/client";
import { formatApiError } from "#/api/error";
import {
  type FeedEntry,
  type PatchFeedEntryRequest,
  usePatchFeedEntry,
} from "#/api/feeds";
import { invalidatePageStructure } from "#/api/keys";
import { buttonStyles } from "#/components/ui/button";
import { IconButton } from "#/components/ui/icon-button";
import {
  Menu,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "#/components/ui/menu";
import { useCopyToClipboard } from "#/hooks/useCopyToClipboard";
import { cn } from "#/lib/cn";
import {
  FeedCaptureEditor,
  FeedTagEditor,
  feedEntryMarkdownLink,
  safeFeedEntryUrl,
} from "./FeedReaderPane";

type Editor = { capture: string } | { tags: FeedEntry };
type EntryActions = {
  edit: (editor: Editor) => void;
  patch: (change: PatchFeedEntryRequest & { id: number }) => Promise<FeedEntry>;
};
const ActionsContext = createContext<EntryActions | null>(null);

/** Keep drafts alive if an optimistic tag change filters their row out. */
export function FeedEntryActionsProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { mutateAsync: patch } = usePatchFeedEntry();
  const [editor, edit] = useState<Editor | null>(null);
  const actions = useMemo(() => ({ patch, edit }), [patch]);
  return (
    <ActionsContext.Provider value={actions}>
      {children}
      {editor && "capture" in editor ? (
        <FeedCaptureEditor
          dialog
          markdownLink={editor.capture}
          onCancel={() => edit(null)}
          onCaptured={() => {
            edit(null);
            toast.success("Captured in today’s journal.");
          }}
        />
      ) : editor ? (
        <FeedTagEditor dialog entry={editor.tags} onClose={() => edit(null)} />
      ) : null}
    </ActionsContext.Provider>
  );
}

type EntryActionProps = {
  entry: FeedEntry;
  onPreview: () => void;
  compact?: boolean;
  onExclude?: () => void;
};

export function FeedEntryActions({
  entry,
  onPreview,
  compact,
  onExclude,
}: EntryActionProps) {
  const actions = useContext(ActionsContext);
  const [open, setOpen] = useState(false);
  if (!actions) {
    throw new Error("FeedEntryActions needs FeedEntryActionsProvider");
  }
  const { patch, edit } = actions;
  const size = compact ? "h-7 w-7" : "h-8 w-8";
  return (
    <div className="flex shrink-0 items-center">
      <button
        type="button"
        data-feed-save
        aria-label={`Save ${entry.title}`}
        aria-pressed={entry.bookmarked}
        title={entry.bookmarked ? "Unsave" : "Save"}
        className={buttonStyles(
          "ghost",
          "icon",
          cn(
            size,
            "pointer-coarse:h-11 pointer-coarse:w-11",
            !entry.bookmarked && "text-mute",
          ),
        )}
        onClick={() => {
          void patch({ id: entry.id, bookmarked: !entry.bookmarked }).catch(
            (error) =>
              toast.error(
                formatApiError(error, "Could not change saved entries."),
              ),
          );
        }}
      >
        <Bookmark
          aria-hidden
          className={cn("size-4", entry.bookmarked && "fill-current")}
        />
      </button>
      <MenuTrigger isOpen={open} onOpenChange={setOpen}>
        <IconButton
          aria-label={`More actions for ${entry.title}`}
          className={cn(
            size,
            "text-mute pointer-coarse:h-11 pointer-coarse:w-11",
          )}
        >
          <Ellipsis aria-hidden />
        </IconButton>
        <Menu aria-label={`Actions for ${entry.title}`}>
          {open ? (
            <EntryMenuItems
              entry={entry}
              onPreview={onPreview}
              onExclude={onExclude}
              patch={patch}
              edit={edit}
            />
          ) : null}
        </Menu>
      </MenuTrigger>
    </div>
  );
}

function EntryMenuItems({
  entry,
  onPreview,
  onExclude,
  patch,
  edit,
}: EntryActionProps & EntryActions) {
  const { copy } = useCopyToClipboard();
  const url = safeFeedEntryUrl(entry.url);
  const markdown = feedEntryMarkdownLink(entry.title, url);
  const status = $api.useQuery("get", "/api/vault/archive/status", undefined, {
    enabled: !!url,
    throwOnError: false,
    retry: false,
  });
  const client = useQueryClient();
  const archive = $api.useMutation("post", "/api/vault/archive/url", {
    meta: { archiveUrl: url },
    onSuccess: (result) => {
      if (result.status === "created") invalidatePageStructure(client);
    },
  });
  const archiving = useIsMutating({
    mutationKey: ["post", "/api/vault/archive/url"],
    predicate: ({ meta }) => meta?.archiveUrl === url,
  });

  return (
    <>
      <MenuItem id="preview" onAction={onPreview}>
        Preview
      </MenuItem>
      {markdown ? (
        <MenuItem id="capture" onAction={() => edit({ capture: markdown })}>
          Capture in journal
        </MenuItem>
      ) : null}
      {markdown ? (
        <MenuItem id="copy" onAction={() => void copy(markdown)}>
          Copy Markdown link
        </MenuItem>
      ) : null}
      {url && status.data?.enabled ? (
        <MenuItem
          id="archive"
          isDisabled={archiving > 0}
          onAction={() => {
            toast.promise(archive.mutateAsync({ body: { url } }), {
              loading: "Archiving article…",
              success: (result) => {
                if (result.rubbish_item_id) {
                  return "Already archived in the Rubbish Bin.";
                }
                return result.status === "already_exists"
                  ? "Article already archived."
                  : "Article archived.";
              },
              error: (error) =>
                formatApiError(error, "Could not archive article."),
            });
          }}
        >
          {archiving ? "Archiving…" : "Archive"}
        </MenuItem>
      ) : null}
      <MenuSeparator />
      <MenuItem id="tags" onAction={() => edit({ tags: entry })}>
        Tags
      </MenuItem>
      <MenuItem
        id="read"
        onAction={() => {
          void patch({ id: entry.id, read: !entry.read }).catch((error) =>
            toast.error(formatApiError(error, "Could not change read status.")),
          );
        }}
      >
        {entry.read ? "Mark unread" : "Mark read"}
      </MenuItem>
      {onExclude ? (
        <MenuItem id="exclude" onAction={onExclude}>
          Hide similar titles…
        </MenuItem>
      ) : null}
    </>
  );
}
