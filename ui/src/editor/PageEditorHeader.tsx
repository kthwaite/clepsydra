import { FileCode } from "lucide-react";
import { useState } from "react";
import { Button as UiButton } from "#/components/ui/button";
import { TooltipIconButton } from "#/components/ui/icon-button";
import { TagInput } from "#/components/ui/tag-input";

interface PageEditorHeaderProps {
  path: string;
  title: string;
  onTitleChange: (title: string) => void;
  tags: string[];
  tagSuggestions: string[];
  onTagSuggestionQueryChange?: (query: string) => void;
  tagSuggestionsLoading?: boolean;
  tagSuggestionsError?: Error | null;
  onRetryTagSuggestions?: () => void;
  derivedTags?: string[];
  onTagsChange: (tags: string[]) => void;
  aliases: string[];
  onAliasesChange?: (aliases: string[]) => void;
  /** Flush a save immediately — wired to title/tag blur. */
  onSaveNow?: () => void | Promise<void>;
  /** When set, the title renders as this static text and cannot be edited
   *  (JOURNAL pages: the formatted day label). */
  readOnlyTitle?: string;
  encrypted?: boolean;
  onRequestLock?: () => Promise<boolean>;
  /** When set, renders a "Raw Markdown" icon button beside the title. */
  onOpenRawMarkdown?: () => void;
}

/** Last path segment, e.g. "notes/ideas/my-note.md" → "my-note.md". */
function filename(path: string): string {
  return path.split("/").pop() || path;
}

/**
 * The Raw Markdown toggle: an icon button with a tooltip.
 * Shared by `PageEditorHeader` and Folio's `ReadOnlyPageHeader`.
 */
export function RawMarkdownButton({ onPress }: { onPress: () => void }) {
  return (
    <TooltipIconButton aria-label="Raw Markdown" onPress={onPress}>
      <FileCode size={14} />
    </TooltipIconButton>
  );
}

export function PageEditorHeader({
  path,
  title,
  onTitleChange,
  tags,
  tagSuggestions,
  onTagSuggestionQueryChange,
  tagSuggestionsLoading = false,
  tagSuggestionsError = null,
  onRetryTagSuggestions,
  derivedTags = [],
  onTagsChange,
  aliases,
  onAliasesChange,
  onSaveNow,
  readOnlyTitle,
  encrypted = false,
  onRequestLock,
  onOpenRawMarkdown,
}: PageEditorHeaderProps) {
  const [locking, setLocking] = useState(false);
  const [lockError, setLockError] = useState<string | null>(null);

  const requestLock = async () => {
    if (!onRequestLock || locking) return;
    setLocking(true);
    setLockError(null);
    try {
      const locked = await onRequestLock();
      if (!locked) {
        setLockError("Unable to lock while an editor has unsaved changes.");
      }
    } catch {
      setLockError("Unable to lock while an editor has unsaved changes.");
    } finally {
      setLocking(false);
    }
  };
  const flush = () => {
    void Promise.resolve(onSaveNow?.()).catch(() => undefined);
  };

  return (
    <div className="max-md:flex max-md:flex-col max-md:gap-3">
      {encrypted && onRequestLock ? (
        <div className="mb-2 flex items-center justify-end gap-2 max-md:mb-0 max-md:min-h-11 max-md:w-full max-md:justify-between">
          <span className="text-[13px] text-mute">Encrypted</span>
          <UiButton
            variant="secondary"
            size="sm"
            className="max-md:min-h-11"
            isDisabled={locking}
            onPress={() => void requestLock()}
            aria-label="Lock encrypted notes"
          >
            {locking ? "Locking…" : "Lock"}
          </UiButton>
        </div>
      ) : null}
      {lockError ? (
        <p role="alert" className="mb-2 text-[13px] text-hot">
          {lockError}
        </p>
      ) : null}
      <div className="flex items-start gap-2">
        {readOnlyTitle !== undefined ? (
          <h1 className="-ml-0.5 min-w-0 w-full flex-1 break-words text-[52px] font-black leading-[1.08] tracking-[-0.04em] text-ink max-md:text-[38px]">
            {readOnlyTitle}
          </h1>
        ) : (
          <textarea
            rows={1}
            aria-label="Page title"
            value={title}
            onChange={(event) =>
              onTitleChange(event.currentTarget.value.replace(/[\r\n]/g, ""))
            }
            onBlur={flush}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
              }
            }}
            placeholder={filename(path)}
            // Keep the descenders inside the clipped textarea's content box.
            className="field-sizing-content -ml-0.5 block min-w-0 w-full max-w-full flex-1 resize-none overflow-hidden whitespace-pre-wrap break-words bg-transparent pb-[0.15em] text-[52px] font-black leading-[1.08] tracking-[-0.04em] text-ink outline-none placeholder:text-faint focus-visible:outline-2 focus-visible:outline-offset-2 max-md:min-h-11 max-md:text-[38px]"
          />
        )}
        {onOpenRawMarkdown ? (
          <div className="flex shrink-0 items-center gap-1 pt-3 max-md:pt-0">
            <RawMarkdownButton onPress={onOpenRawMarkdown} />
          </div>
        ) : null}
      </div>

      <TagInput
        label="Tags"
        values={tags}
        readOnlyValues={derivedTags}
        suggestions={tagSuggestions}
        onSuggestionQueryChange={onTagSuggestionQueryChange}
        suggestionsLoading={tagSuggestionsLoading}
        suggestionsError={tagSuggestionsError}
        onRetrySuggestions={onRetryTagSuggestions}
        onChange={onTagsChange}
        onBlur={flush}
        hideLabel
        placeholder="Add tag..."
        className="folio-tags"
      />

      {onAliasesChange && (
        <TagInput
          label="Aliases"
          values={aliases}
          onChange={onAliasesChange}
          onBlur={flush}
          placeholder="Add alias..."
          className="mt-2 max-md:mt-0 max-md:w-full"
        />
      )}
    </div>
  );
}
