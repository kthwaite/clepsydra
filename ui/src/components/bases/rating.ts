export const DEFAULT_RATING_MAX = 5;
export const RATING_LIMIT = 10;

export function isRating(value: unknown, max: number): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= max
  );
}
