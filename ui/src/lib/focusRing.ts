/** Offset keyboard focus remains visible around a solid selection. */
export const FOCUS_RING =
  "outline-none data-[focus-visible]:outline-2 data-[focus-visible]:outline-solid data-[focus-visible]:outline-ink data-[focus-visible]:outline-offset-2";

/** Same outline for plain elements (no React Aria focus attributes). */
export const FOCUS_RING_NATIVE =
  "outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ink focus-visible:outline-offset-2";

/** Inset for options inside clipping scroll containers. */
export const OPTION_FOCUS =
  "outline-none data-[focus-visible]:outline-2 data-[focus-visible]:outline-solid data-[focus-visible]:-outline-offset-3 data-[focus-visible]:outline-ink data-[selected]:data-[focus-visible]:outline-ground";
