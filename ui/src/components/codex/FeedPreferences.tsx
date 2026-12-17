import { useNavigate } from "@tanstack/react-router";
import { Ellipsis } from "lucide-react";
import { type ReactNode, useState } from "react";
import { type Key, Link, RouterProvider } from "react-aria-components";
import { type Feed, useFeedPreferences } from "#/api/feeds";
import { Button, buttonStyles } from "#/components/ui/button";
import { IconButton } from "#/components/ui/icon-button";
import {
  Menu,
  MenuItem,
  MenuSection,
  MenuSeparator,
  MenuTrigger,
} from "#/components/ui/menu";
import { Select, SelectItem } from "#/components/ui/select";
import { TextField } from "#/components/ui/text-field";
import { CodexModalShell } from "./CodexModalShell";

const visibilityOptions = [
  {
    id: "following",
    label: "Following",
    description: "Atrium, Sources and Timeline",
  },
  {
    id: "occasional",
    label: "Occasional",
    description: "Sources and Timeline",
  },
  { id: "quiet", label: "Quiet", description: "Timeline only" },
] as const;

function PreferenceError({ error }: { error: unknown }) {
  if (!error) return null;
  return (
    <span role="alert" className="text-[13px] font-bold text-ink wrap-anywhere">
      {typeof error === "object" && "message" in error
        ? String(error.message)
        : "Could not save source preferences. Try again."}
    </span>
  );
}

// Keep browser link actions (including opening a new tab) without reloading the workspace.
function HistoryNavigation({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  return (
    <RouterProvider navigate={(href) => navigate({ href })}>
      {children}
    </RouterProvider>
  );
}

export function FeedPreferences({
  feed,
  suggest,
  onClose,
}: {
  feed: Feed;
  suggest?: string;
  onClose?: () => void;
}) {
  if (suggest === undefined) return <FeedControls feed={feed} />;
  return (
    <ExclusionEditor
      key={`${feed.id}:${suggest}`}
      feed={feed}
      suggest={suggest}
      onClose={onClose}
    />
  );
}

export function FeedControls({
  feed,
  inline = false,
}: {
  feed: Feed;
  inline?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const { mutate, isPending, error } = useFeedPreferences();
  const title = feed.title_override || feed.title;
  const visibility = feed.visibility ?? "following";
  const exclusions = feed.exclusions ?? [];
  const href = `/feeds?source=${feed.id}`;
  const rulesLabel = exclusions.length
    ? `Title exclusions (${exclusions.length})`
    : "Title exclusions";
  const changeVisibility = (id: Key | null) => {
    const option = visibilityOptions.find((option) => option.id === id);
    if (option && option.id !== visibility) {
      mutate({ id: feed.id, visibility: option.id, exclusions });
    }
  };

  return (
    <>
      {inline ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-1 gap-y-1.5">
          <Select
            className="w-[8.5rem] max-w-full"
            aria-label={`Visibility for ${title}`}
            value={visibility}
            isDisabled={isPending}
            onChange={changeVisibility}
          >
            {visibilityOptions.map(({ id, label }) => (
              <SelectItem key={id} id={id}>
                {label}
              </SelectItem>
            ))}
          </Select>
          <HistoryNavigation>
            <Link
              href={href}
              aria-label={`Full history for ${title}`}
              className={buttonStyles("ghost", "sm", "max-md:h-11")}
            >
              Full history
            </Link>
          </HistoryNavigation>
          <Button
            variant="ghost"
            size="sm"
            className="max-md:h-11"
            aria-label={`${rulesLabel} for ${title}`}
            isDisabled={isPending}
            onPress={() => setEditing(true)}
          >
            {rulesLabel}
          </Button>
        </div>
      ) : (
        <MenuTrigger>
          <IconButton
            aria-label={`Source options for ${title}`}
            className="max-md:size-11"
            isPending={isPending}
          >
            <Ellipsis aria-hidden />
          </IconButton>
          <HistoryNavigation>
            <Menu aria-label={`Source options for ${title}`}>
              <MenuItem href={href}>Full history</MenuItem>
              <MenuSeparator />
              <MenuSection
                aria-label="Visibility"
                selectionMode="single"
                selectedKeys={[visibility]}
                disallowEmptySelection
                onSelectionChange={(keys) => {
                  if (keys === "all") return;
                  for (const key of keys) changeVisibility(key);
                }}
              >
                {visibilityOptions.map(({ id, label, description }) => (
                  <MenuItem key={id} id={id} description={description}>
                    {label}
                  </MenuItem>
                ))}
              </MenuSection>
              <MenuSeparator />
              <MenuItem onAction={() => setEditing(true)}>
                {rulesLabel}
              </MenuItem>
            </Menu>
          </HistoryNavigation>
        </MenuTrigger>
      )}
      <PreferenceError error={error} />
      {editing && (
        <ExclusionEditor feed={feed} onClose={() => setEditing(false)} />
      )}
    </>
  );
}

function suggestedPhrase(title: string) {
  const text = title.trim();
  const series = text.replace(/[\s#]\d+(?:[./-]\d+)*$/u, "").trimEnd();
  if (series === text) return text;
  return series.replace(/[:–—-]$/u, "").trimEnd() || text;
}

function exclusionError(phrase: string, kept: string[]) {
  if (!phrase) return;
  if (phrase.length > 200 && Array.from(phrase).length > 200) {
    return "Use at most 200 characters.";
  }
  const lower = phrase.toLowerCase();
  if (kept.some((rule) => rule.toLowerCase() === lower)) {
    return "This phrase is already excluded.";
  }
  if (kept.length >= 64) {
    return "Remove a phrase before adding another. The limit is 64.";
  }
}

function ExclusionEditor({
  feed,
  suggest = "",
  onClose,
}: {
  feed: Feed;
  suggest?: string;
  onClose?: () => void;
}) {
  const [open, setOpen] = useState(true);
  const [draft, setDraft] = useState(() => suggestedPhrase(suggest));
  const [removed, setRemoved] = useState<string[]>([]);
  const { mutate, error, isPending } = useFeedPreferences();
  if (!open) return null;

  const title = `Title exclusions for ${feed.title_override || feed.title}`;
  const rules = feed.exclusions ?? [];
  const kept = removed.length
    ? rules.filter((rule) => !removed.includes(rule))
    : rules;
  const phrase = draft.trim();
  const problem = exclusionError(phrase, kept);
  const canSave =
    !isPending && !problem && (phrase !== "" || kept.length < rules.length);
  const close = () => {
    setOpen(false);
    onClose?.();
  };

  return (
    <CodexModalShell
      ariaLabel={title}
      maxWidthClassName="max-w-[520px]"
      panelClassName="md:max-h-[calc(100dvh-6rem)] md:overflow-y-auto"
      onDismiss={close}
    >
      <form
        className="flex min-w-0 flex-col gap-4 p-5 md:p-6"
        onSubmit={(event) => {
          event.preventDefault();
          if (!canSave) return;
          mutate(
            {
              id: feed.id,
              visibility: feed.visibility ?? "following",
              exclusions: phrase ? [...kept, phrase] : kept,
            },
            { onSuccess: close },
          );
        }}
      >
        <h2 className="text-[25px] leading-[1.2] font-[850] tracking-[-0.04em] wrap-anywhere">
          {title}
        </h2>
        <p className="text-[14px] text-ink-2">
          Hide matching posts from Atrium, Sources and Timeline. Full history
          still shows them, and Saved keeps your bookmarks.
        </p>
        <TextField
          autoFocus
          label="Title contains"
          description="Matches the exact phrase anywhere in the title, ignoring case."
          value={draft}
          onChange={setDraft}
          isDisabled={isPending}
          isInvalid={Boolean(problem)}
          errorMessage={problem}
        />
        {rules.length > 0 && (
          <ul
            aria-label="Excluded phrases"
            className="max-h-56 divide-y divide-rule overflow-y-auto border-y border-rule"
          >
            {rules.map((rule) => {
              const deleting = removed.includes(rule);
              return (
                <li
                  key={rule}
                  className="flex items-center justify-between gap-2 py-1 text-[14px] wrap-anywhere"
                >
                  {deleting ? <del>{rule}</del> : <span>{rule}</span>}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="shrink-0 max-md:h-11"
                    aria-label={
                      deleting ? `Undo removal of ${rule}` : `Remove ${rule}`
                    }
                    isDisabled={isPending}
                    onPress={() =>
                      setRemoved(
                        deleting
                          ? removed.filter((item) => item !== rule)
                          : [...removed, rule],
                      )
                    }
                  >
                    {deleting ? "Undo" : "Remove"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <PreferenceError error={error} />
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" onPress={close}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" isDisabled={!canSave}>
            {isPending ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </form>
    </CodexModalShell>
  );
}

export function ExcludedTitle({ feed, title }: { feed: Feed; title: string }) {
  if (!feed.exclusions?.length) return null;
  const lower = title.toLowerCase();
  const matches = feed.exclusions.filter((rule) =>
    lower.includes(rule.toLowerCase()),
  );
  return matches.length ? (
    <MatchingRules feed={feed} matches={matches} />
  ) : null;
}

function MatchingRules({ feed, matches }: { feed: Feed; matches: string[] }) {
  const { mutate, isPending, error } = useFeedPreferences();
  return (
    <span className="flex min-w-0 flex-col text-[13px] text-mute">
      {matches.map((rule) => (
        <span
          key={rule}
          className="flex flex-wrap items-center gap-x-1 wrap-anywhere"
        >
          <span>Excluded by “{rule}”</span>
          <Button
            size="sm"
            variant="ghost"
            className="px-2 underline underline-offset-2 max-md:h-11"
            aria-label={`Undo exclusion of ${rule} for ${feed.title_override || feed.title}`}
            isDisabled={isPending}
            onPress={() =>
              mutate({
                id: feed.id,
                visibility: feed.visibility ?? "following",
                exclusions: (feed.exclusions ?? []).filter(
                  (item) => item !== rule,
                ),
              })
            }
          >
            Undo
          </Button>
        </span>
      ))}
      <PreferenceError error={error} />
    </span>
  );
}
