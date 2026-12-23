import { describe, expect, test } from "bun:test";
import { windowEnd } from "./list-window.ts";

describe("windows over items of unequal height", () => {
  const heights = [2, 1, 3, 2, 1, 2];

  test("a window takes whole items while they fit, and at least one", () => {
    expect(windowEnd(heights, 0, 5)).toBe(2);
    expect(windowEnd(heights, 2, 5)).toBe(4);
    expect(windowEnd(heights, 2, 2)).toBe(3);
    expect(windowEnd(heights, 5, 9)).toBe(6);
  });
});
