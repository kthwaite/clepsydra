import { useEffect, useId, useRef, useState } from "react";
import type { PageSummary } from "#/api/types";
import { useCreatePerson } from "#/hooks/usePeople";
import { cn } from "#/lib/cn";

export type LinkMode = "all" | "wiki" | "person";
export type LinkPage = Pick<
  PageSummary,
  "title" | "canonical_name" | "path" | "kind"
> &
  Partial<Pick<PageSummary, "aliases">>;

type Option = { label: string; path?: string; choose: () => void };

export function SelectionLinkPicker({
  id,
  mode,
  pages,
  initialQuery,
  onInsert,
  onCancel,
}: {
  id: string;
  mode: LinkMode;
  pages?: LinkPage[];
  initialQuery: string;
  onInsert: (target: string, kind: "page" | "url") => void;
  onCancel: () => void;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(initialQuery);
  const [index, setIndex] = useState(0);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createPerson = useCreatePerson();
  const title = query.trim();
  const needle = title.toLowerCase();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const create = async () => {
    if (creating) return;
    setCreating(true);
    setError(null);
    try {
      const path = await createPerson(title);
      // Escape, a different selection, or navigation can dismiss this picker
      // while the request is in flight. Never link into the next selection.
      if (inputRef.current) onInsert(path, "page");
    } catch {
      setError(`Could not create “${title}”. Try again.`);
    } finally {
      setCreating(false);
    }
  };

  const options: Option[] = [];
  for (const page of pages ?? []) {
    if (mode === "person" && page.kind !== "PERSON") continue;
    const label = page.title ?? page.canonical_name;
    if (
      !label.toLowerCase().includes(needle) &&
      !page.canonical_name.toLowerCase().includes(needle) &&
      !page.path.toLowerCase().includes(needle) &&
      !(
        mode === "person" &&
        page.aliases?.some((alias) => alias.toLowerCase().includes(needle))
      )
    )
      continue;
    options.push({
      label,
      path: page.path,
      choose: () => onInsert(label, "page"),
    });
    if (options.length === 8) break;
  }
  if (
    mode === "all" &&
    /^https?:\/\/\S+$/i.test(title) &&
    URL.canParse(title)
  ) {
    options.push({
      label: "Link to URL",
      choose: () => onInsert(title, "url"),
    });
  } else if (mode === "person" && title && pages && options.length === 0) {
    options.push({
      label: creating ? `Creating “${title}”…` : `Create person “${title}”`,
      choose: create,
    });
  }
  const active = Math.min(index, options.length - 1);

  return (
    <div
      id={id}
      className="w-72 p-1"
      onPointerDown={(event) => event.stopPropagation()}
    >
      <input
        ref={inputRef}
        role="combobox"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-expanded={options.length > 0}
        aria-activedescendant={
          active >= 0 ? `${listId}-option-${active}` : undefined
        }
        aria-label={
          mode === "person"
            ? "Person link target"
            : mode === "wiki"
              ? "Wiki link target"
              : "Link target"
        }
        placeholder={
          mode === "person"
            ? "Find a person"
            : mode === "wiki"
              ? "Find a page"
              : "Find a page or enter a URL"
        }
        value={query}
        readOnly={creating}
        onChange={(event) => {
          setQuery(event.target.value);
          setIndex(0);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setIndex(
              Math.max(
                0,
                Math.min(
                  options.length - 1,
                  active + (event.key === "ArrowDown" ? 1 : -1),
                ),
              ),
            );
          } else if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
            if (!creating) options[active]?.choose();
          }
        }}
        className="h-9 w-full bg-sink px-4 text-[14px] text-ink outline-none placeholder:text-mute focus:ring-2 focus:ring-accent"
      />
      {options.length > 0 ? (
        <div
          id={listId}
          role="listbox"
          aria-label="Link targets"
          className="mt-1 max-h-52 overflow-y-auto"
        >
          {options.map((option, i) => (
            <div
              key={option.path ?? option.label}
              role="option"
              id={`${listId}-option-${i}`}
              tabIndex={-1}
              aria-selected={active === i}
              aria-disabled={creating || undefined}
              onMouseEnter={() => setIndex(i)}
              onMouseDown={(event) => {
                event.preventDefault();
                if (!creating) option.choose();
              }}
              className={cn(
                "cursor-pointer px-3 py-1.5 text-[14px] text-ink hover:bg-sink",
                active === i &&
                  "bg-ink text-ground hover:bg-ink [&_div]:text-ground",
              )}
            >
              <div>{option.label}</div>
              {option.path && (
                <div className="truncate text-[12.5px] text-mute">
                  {option.path}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="px-3 pt-2 pb-1 text-[13px] text-mute">
          {mode === "person" ? "No matching people" : "No matching pages"}
        </p>
      )}
      {error && (
        <p role="alert" className="px-3 pt-2 pb-1 text-[13px]">
          {error}
        </p>
      )}
    </div>
  );
}
