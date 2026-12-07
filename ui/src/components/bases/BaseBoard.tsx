import { type ReactNode, useRef, useState } from "react";
import type { Aggregate, GroupResult, QueryRow } from "#/api/bases";
import { formatApiError, isApiConflict } from "#/api/error";
import { Button } from "#/components/ui/button";
import { cn } from "#/lib/cn";
import { FOCUS_RING_NATIVE } from "#/lib/focusRing";
import { type CellValue, formatCellValue } from "./cells/types";
import { groupIdentity } from "./group-collapse";
import { presentationFieldIdentity } from "./local-validation";

/** Keep declared destinations even in an empty or filtered view. Undeclared
 * values remain visible after the options; the unset bucket always comes last. */
export function boardGroups(
  groups: GroupResult[],
  options: readonly string[],
  aggregates: readonly Aggregate[],
): GroupResult[] {
  const byKey = new Map(
    groups.map((group) => [groupIdentity(group.key), group]),
  );
  const emptyValues = aggregates.map(({ fn }) =>
    fn.startsWith("count") || fn === "percent_filled" ? 0 : null,
  );
  const take = (key: string | null) => {
    const id = groupIdentity(key);
    const result = byKey.get(id);
    byKey.delete(id);
    return result ?? { key, total: 0, rows: [], aggregates: emptyValues };
  };
  const columns = options.map(take);
  const unset = take(null);
  return [...columns, ...byKey.values(), unset];
}

function columnName(group: GroupResult) {
  return (
    group.key_label ??
    (group.key === null ? "Unset" : formatCellValue(group.key as CellValue))
  );
}

interface Props {
  groups: GroupResult[];
  field: string;
  columns: readonly string[];
  labelFor(column: string): string;
  renderCell(rows: QueryRow[], row: QueryRow, column: string): ReactNode;
  renderAggregates(values: unknown[]): ReactNode;
  expanded(identity: string): boolean;
  toggle?(identity: string): void;
  canAdd?(key: unknown): boolean;
  addMember?(key: CellValue): void;
  move?(row: QueryRow, from: unknown, to: string | null): Promise<void>;
  addGroup?(name: string): Promise<void>;
}

interface MovingCard {
  row: QueryRow;
  from: unknown;
  to: string | null;
}

export function BaseBoard({
  groups,
  field,
  columns,
  labelFor,
  renderCell,
  renderAggregates,
  expanded,
  toggle,
  canAdd,
  addMember,
  move,
  addGroup,
}: Props) {
  const [moving, setMoving] = useState<MovingCard>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [newGroup, setNewGroup] = useState("");
  const [creating, setCreating] = useState(false);
  const drag = useRef<{ row: QueryRow; from: unknown } | null>(null);
  const root = useRef<HTMLDivElement>(null);

  async function moveCard(
    row: QueryRow,
    from: unknown,
    to: unknown,
    keyboard: boolean,
  ) {
    if (
      !move ||
      moving ||
      from === to ||
      (to !== null && typeof to !== "string")
    )
      return;
    if (keyboard && !expanded(groupIdentity(to))) toggle?.(groupIdentity(to));
    setMoving({ row, from, to });
    setError("");
    setNotice("");
    try {
      await move(row, from, to);
      setNotice(`Moved ${row.title ?? row.path} to ${to ?? "Unset"}.`);
    } catch (err) {
      setError(
        isApiConflict(err)
          ? "This card changed elsewhere. The move was not saved."
          : formatApiError(err, "Could not move this card."),
      );
    } finally {
      setMoving(undefined);
      if (keyboard)
        requestAnimationFrame(() => {
          if (document.activeElement === document.body)
            root.current
              ?.querySelector<HTMLElement>(
                `[data-board-card="${CSS.escape(row.id)}"] select`,
              )
              ?.focus();
        });
    }
  }

  // Overlay only the captured source. A refetch may already reflect the move
  // (or remove the row under a filter); never duplicate or resurrect it.
  const pending =
    moving &&
    groups
      .find((group) => group.key === moving.from)
      ?.rows.some((row) => row.id === moving.row.id)
      ? moving
      : undefined;
  return (
    <div ref={root}>
      {error && (
        <p role="alert" className="mb-2 text-sm text-warn">
          {error}
        </p>
      )}
      <span role="status" className="sr-only">
        {notice}
      </span>
      <section
        className="flex max-w-full items-start gap-3 overflow-x-auto pb-3"
        aria-label="Board columns"
      >
        {groups.map((group) => {
          const id = groupIdentity(group.key);
          const name = columnName(group);
          const open = expanded(id);
          let rows = group.rows;
          let total = group.total;
          if (pending && group.key === pending.from) {
            rows = rows.filter((row) => row.id !== pending.row.id);
            total--;
          } else if (pending && group.key === pending.to) {
            let row = pending.row;
            const identity = presentationFieldIdentity(field);
            for (const column of columns) {
              if (presentationFieldIdentity(column) !== identity) continue;
              if (row === pending.row)
                row = { ...row, columns: { ...row.columns } };
              row.columns[column] = pending.to;
            }
            rows = [...rows, row];
            total++;
          }
          return (
            <section
              key={id}
              aria-label={name}
              className={cn(
                "shrink-0 rounded-xl bg-sink p-2",
                open ? "w-72" : "max-w-52",
              )}
              onDragOver={(event) => {
                if (drag.current && !moving) {
                  event.stopPropagation();
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                }
              }}
              onDrop={(event) => {
                if (!drag.current) return;
                event.stopPropagation();
                event.preventDefault();
                const { row, from } = drag.current;
                drag.current = null;
                void moveCard(row, from, group.key, false);
              }}
            >
              <header className="flex items-center justify-between gap-2 px-1 py-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-auto whitespace-normal text-left font-serif text-xl font-normal italic"
                  aria-expanded={open}
                  isDisabled={!toggle}
                  onPress={() => toggle?.(id)}
                >
                  {name}
                </Button>
                <span className="text-sm text-mute tabular-nums">
                  {rows.length < total ? `${rows.length} of ${total}` : total}
                  <span className="sr-only"> cards</span>
                </span>
              </header>
              {open && (
                <>
                  <div className="flex flex-col gap-2">
                    {rows.map((row) => (
                      <article
                        key={row.id}
                        aria-label={row.title ?? row.path}
                        data-board-card={row.id}
                        draggable={Boolean(move && !moving)}
                        onDragStart={(event) => {
                          if (!move || moving) {
                            event.preventDefault();
                            return;
                          }
                          event.stopPropagation();
                          drag.current = { row, from: group.key };
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData(
                            "application/x-clepsydra-base-card",
                            row.id,
                          );
                        }}
                        onDragEnd={(event) => {
                          event.stopPropagation();
                          drag.current = null;
                        }}
                        className="group relative grid gap-1.5 rounded-xl bg-raise px-3 py-2.5 text-sm [--title:14.5px]"
                      >
                        {columns.map((column) => (
                          <div key={column} className="min-w-0">
                            {column !== "title" && (
                              <span className="text-xs text-mute">
                                {labelFor(column)}
                              </span>
                            )}
                            {renderCell(rows, row, column)}
                          </div>
                        ))}
                        {move && (
                          <select
                            aria-label={`Move ${row.title ?? row.path} to group`}
                            className={cn(
                              "mt-1 max-w-full justify-self-start rounded-lg bg-sink px-2 py-1 text-xs text-ink-2",
                              FOCUS_RING_NATIVE,
                            )}
                            disabled={Boolean(moving)}
                            value={id}
                            onChange={(event) => {
                              const target = groups.find(
                                (candidate) =>
                                  groupIdentity(candidate.key) ===
                                  event.target.value,
                              );
                              if (target)
                                void moveCard(row, group.key, target.key, true);
                            }}
                          >
                            {groups.map((candidate) => (
                              <option
                                key={groupIdentity(candidate.key)}
                                value={groupIdentity(candidate.key)}
                              >
                                {candidate.key === group.key
                                  ? `Move to… (${name})`
                                  : columnName(candidate)}
                              </option>
                            ))}
                          </select>
                        )}
                      </article>
                    ))}
                  </div>
                  {addMember && (
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Add member to ${name}`}
                      isDisabled={!canAdd?.(group.key)}
                      onPress={() => addMember(group.key as CellValue)}
                    >
                      + Add member
                    </Button>
                  )}
                  {group.aggregates.length > 0 && (
                    <footer className="mt-2 flex flex-wrap gap-1">
                      {renderAggregates(group.aggregates)}
                    </footer>
                  )}
                </>
              )}
            </section>
          );
        })}
        {addGroup && (
          <form
            aria-label="New group"
            className="grid w-52 shrink-0 gap-2 rounded-xl bg-sink p-3"
            onSubmit={async (event) => {
              event.preventDefault();
              const name = newGroup.trim();
              if (!name || creating) return;
              if (groups.some((group) => group.key === name)) {
                setError("A group with that name already exists.");
                return;
              }
              setCreating(true);
              setError("");
              try {
                await addGroup(name);
                setNewGroup("");
                setNotice(`Added group ${name}.`);
              } catch (err) {
                setError(formatApiError(err, "Could not add this group."));
              } finally {
                setCreating(false);
              }
            }}
          >
            <label className="grid gap-1 text-sm text-mute">
              New group
              <input
                value={newGroup}
                onChange={(event) => setNewGroup(event.target.value)}
                disabled={creating}
                className={cn(
                  "rounded-lg bg-raise px-2 py-1 text-ink",
                  FOCUS_RING_NATIVE,
                )}
              />
            </label>
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              isDisabled={creating || !newGroup.trim()}
            >
              Add group
            </Button>
          </form>
        )}
      </section>
    </div>
  );
}
