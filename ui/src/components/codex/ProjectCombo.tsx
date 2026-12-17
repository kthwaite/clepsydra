import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Button,
  ComboBox,
  Input,
  ListBox,
  ListBoxItem,
  Popover,
  useFilter,
} from "react-aria-components";
import { formatApiError } from "#/api/error";
import { cn } from "#/lib/cn";
import { FOCUS_RING } from "#/lib/focusRing";

export interface ProjectComboProps {
  value: string | null;
  /** Slugs PROJECT pages declare — the only values that can commit. */
  options: string[];
  ariaLabel?: string;
  ariaDescribedBy?: string;
  menuTrigger?: "focus" | "input" | "manual";
  /** Omitted on pick-only controls. Resolves to the declared slug. */
  onCreate?: (draft: string) => Promise<string>;
  onCreatingChange?: (creating: boolean) => void;
  onAssign: (slug: string) => void;
  onClear: () => void;
}

const NO_SUCH_PROJECT = "No such project.";

// Mirrors clep-vault's project::validate_slug. Do not trim an invalid draft
// into a different declaration; only completion of existing slugs trims.
function invalidProjectSlug(slug: string): string | null {
  for (const segment of slug.split("/")) {
    if (!segment) return "A project cannot have an empty path segment.";
    if (segment === "." || segment === "..") {
      return "A project cannot contain dot segments.";
    }
    if (segment.startsWith(" ") || segment.endsWith(" ")) {
      return "A project segment cannot start or end with a space.";
    }
    if (/[^\p{Alphabetic}\p{N} _-]/u.test(segment)) {
      return "Use only letters, digits, spaces, -, _ and / in a project.";
    }
  }
  return null;
}

/** Enter/Tab complete a sole listed result; blur commits exact spellings.
 * Only activating the distinct Create Project row may declare a new slug. */
export function ProjectCombo({
  value,
  options,
  ariaLabel,
  ariaDescribedBy,
  menuTrigger,
  onCreate,
  onCreatingChange,
  onAssign,
  onClear,
}: ProjectComboProps) {
  // `selected` mirrors `value` but leads it: a pick lands here at once so the
  // listbox closes and the follow-up blur sees nothing new to assign, even
  // when the caller leaves `value` unchanged (bulk apply).
  const [selected, setSelected] = useState(value);
  const [draft, setDraft] = useState(value ?? "");
  const [hint, setHint] = useState<string | null>(null);
  // Enter on a bare draft remounts the ComboBox (as PersonCombo does after a
  // pick). With selection and input both controlled, react-aria's own Enter
  // commit expects the input to become the selected item's text; a draft kept
  // as typed, or normalised to the slug's spelling, has its next render reopen
  // the listbox. A fresh mount starts closed and in step; focus is put back.
  const [epoch, setEpoch] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedRef = useRef(value);
  const skipBlur = useRef(false);
  const request = useRef<symbol | null>(null);
  const [creating, setCreating] = useState(false);
  const assign = useRef(onAssign);
  useLayoutEffect(() => {
    assign.current = onAssign;
  }, [onAssign]);
  const { contains } = useFilter({ sensitivity: "base" });

  useLayoutEffect(() => {
    setSelected(value);
    selectedRef.current = value;
    setDraft(value ?? "");
    setHint(null);
    setCreating(false);
    return () => {
      if (request.current) {
        request.current = null;
        onCreatingChange?.(false);
      }
    };
  }, [value, onCreatingChange]);

  useEffect(() => {
    if (epoch > 0) inputRef.current?.focus();
  }, [epoch]);

  const findListed = (text: string): string | undefined => {
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    if (options.includes(trimmed)) return trimmed;
    const needle = trimmed.toLowerCase();
    return options.find((slug) => slug.toLowerCase() === needle);
  };
  const unmatched = Boolean(
    onCreate && draft && draft !== selected && !findListed(draft),
  );
  const invalid = unmatched ? invalidProjectSlug(draft) : null;
  const canCreate = unmatched && !invalid && !creating;

  const pick = (slug: string) => {
    setSelected(slug);
    selectedRef.current = slug;
    setDraft(slug);
    setHint(null);
    assign.current(slug);
  };

  const create = async () => {
    if (!onCreate || !canCreate || request.current) return;
    const token = Symbol();
    request.current = token;
    setCreating(true);
    onCreatingChange?.(true);
    setHint(null);
    try {
      const slug = await onCreate(draft);
      if (request.current === token) pick(slug);
    } catch (error) {
      if (request.current === token) {
        setHint(formatApiError(error, `Could not create project “${draft}”.`));
      }
    } finally {
      if (request.current === token) {
        request.current = null;
        setCreating(false);
        onCreatingChange?.(false);
      }
    }
  };

  const commitDraft = (keepFocus: boolean) => {
    if (request.current) return;
    const matches = draft.trim()
      ? options.filter((slug) => contains(slug, draft.trim()))
      : [];
    const slug =
      findListed(draft) ?? (matches.length === 1 ? matches[0] : undefined);
    if (slug === undefined) {
      setHint(
        invalid ??
          (canCreate
            ? "Choose Create Project to declare this slug."
            : draft.trim() && matches.length === 0
              ? NO_SUCH_PROJECT
              : null),
      );
    } else if (slug !== selectedRef.current) {
      pick(slug);
    } else {
      setDraft(slug);
      setHint(null);
    }
    if (keepFocus) setEpoch((n) => n + 1);
    else if (slug !== undefined) skipBlur.current = true;
  };

  const settleDraft = () => {
    if (request.current) return;
    if (skipBlur.current) {
      skipBlur.current = false;
      return;
    }
    const slug = findListed(draft);
    if (slug === undefined) {
      setDraft(selected ?? "");
    } else if (slug !== selectedRef.current) {
      pick(slug);
    } else {
      setDraft(slug);
    }
    setHint(null);
  };

  return (
    <div className="flex flex-col">
      <div className="relative min-w-0">
        <ComboBox
          key={epoch}
          aria-label={ariaLabel ?? "Project"}
          aria-describedby={ariaDescribedBy}
          menuTrigger={menuTrigger}
          allowsEmptyCollection={canCreate}
          isReadOnly={creating}
          selectedKey={selected}
          inputValue={draft}
          onInputChange={(text) => {
            if (request.current) return;
            setDraft(text);
            setHint(null);
          }}
          onSelectionChange={(key) => {
            // With both selection and input controlled, react-aria echoes the
            // current key on Enter/blur; only a new key is a pick.
            if (key === -1) {
              void create();
              return;
            }
            if (
              typeof key === "string" &&
              key !== selectedRef.current &&
              !request.current
            ) {
              pick(key);
            }
          }}
          className="relative min-w-0"
        >
          <Input
            ref={inputRef}
            placeholder="None"
            onKeyDownCapture={(event) => {
              if (
                event.nativeEvent.isComposing ||
                event.nativeEvent.keyCode === 229
              ) {
                event.stopPropagation();
                return;
              }
              if (event.key === "Tab") {
                // Keep native focus traversal; don't remount or refocus.
                event.stopPropagation();
                commitDraft(false);
              } else if (
                event.key === "Enter" &&
                !event.currentTarget.getAttribute("aria-activedescendant")
              ) {
                event.preventDefault();
                event.stopPropagation();
                commitDraft(true);
              }
            }}
            onBlur={settleDraft}
            className={cn(
              "h-8 w-full rounded-lg bg-sink pr-9 pl-2.5 text-[13.5px] outline-none transition-colors",
              "placeholder:text-mute",
              "data-[focused]:bg-raise data-[focused]:text-ink data-[focused]:ring-2 data-[focused]:ring-accent",
              "text-ink",
            )}
          />
          <Popover className="w-(--trigger-width) bg-raise p-1 border border-keyline outline-none">
            <ListBox className="max-h-[280px] overflow-auto outline-none">
              {options.map((p) => (
                <ListBoxItem
                  key={p}
                  id={p}
                  textValue={p}
                  className={cn(
                    "cursor-pointer rounded-lg px-2.5 py-1.5 text-[13.5px] text-ink-2 outline-none",
                    "data-[hovered]:bg-sink data-[hovered]:text-ink",
                    "data-[focused]:bg-sink data-[focused]:text-ink",
                    "data-[selected]:bg-accent-tint data-[selected]:text-ink",
                  )}
                >
                  {p}
                </ListBoxItem>
              ))}
              {canCreate ? (
                <ListBoxItem
                  id={-1}
                  textValue={draft}
                  className="cursor-pointer rounded-lg px-2.5 py-1.5 text-[13.5px] text-accent outline-none data-[focused]:bg-sink data-[hovered]:bg-sink"
                >
                  Create Project “{draft}”
                </ListBoxItem>
              ) : null}
            </ListBox>
          </Popover>
          {value !== null && (
            <Button
              slot={null}
              aria-label={ariaLabel ? `Clear ${ariaLabel}` : "Clear project"}
              aria-describedby={ariaDescribedBy}
              isDisabled={creating}
              onPress={() => {
                selectedRef.current = null;
                setSelected(null);
                setDraft("");
                setHint(null);
                onClear();
                inputRef.current?.focus();
              }}
              className={cn(
                "absolute right-0.5 top-0.5 flex h-7 w-7 cursor-pointer items-center justify-center text-[15px] text-mute transition-colors",
                "data-[hovered]:bg-sink data-[hovered]:text-hot",
                FOCUS_RING,
              )}
            >
              ×
            </Button>
          )}
        </ComboBox>
      </div>
      {/* Always mounted so assistive tech announces the hint when it lands. */}
      <div
        role="status"
        className={cn(
          "text-[12.5px]",
          creating ? "text-mute" : "text-hot",
          (creating || hint || invalid) && "mt-1",
        )}
      >
        {creating ? "Creating project…" : (hint ?? invalid)}
      </div>
    </div>
  );
}
