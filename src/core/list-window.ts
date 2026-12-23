/**
 * Items of unequal height, windowed by whole items. `room` is the rows the window may fill, and
 * a window always holds at least one item, however tall.
 */
export function windowEnd(heights: readonly number[], start: number, room: number): number {
  let used = 0;
  let end = start;
  while (end < heights.length && (end === start || used + (heights[end] ?? 0) <= room)) {
    used += heights[end] ?? 0;
    end += 1;
  }
  return end;
}
