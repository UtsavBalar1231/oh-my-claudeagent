import { expect, test } from "bun:test";
import { breakerNote, bumpErrorCount, DECAY_MS, type ErrorCount } from "./error-counts.ts";

const T0 = 1_786_000_000_000;

function streak(errors: readonly string[]): ErrorCount {
  const counts = new Map<string, ErrorCount>();
  return errors.map((error, index) => bumpErrorCount(counts, "k", error, T0 + index * 1_000)).at(-1) as ErrorCount;
}

test("the first failure counts one and records its error and time", () => {
  expect(streak(["boom"])).toEqual({ count: 1, lastFailureAt: T0, error: "boom" });
});

test("one error accumulates under its key and other keys keep their own count", () => {
  const counts = new Map<string, ErrorCount>();
  bumpErrorCount(counts, "Edit:edit_error", "a", T0);
  expect(bumpErrorCount(counts, "Bash:bash_error", "a", T0 + 1).count).toBe(1);
  expect(bumpErrorCount(counts, "Edit:edit_error", "a", T0 + 2).count).toBe(2);
});

test("a different error starts over", () => {
  expect(streak(["a", "a", "b"]).count).toBe(1);
  expect(streak(["a", "b", "a"]).count).toBe(1);
});

test("errors that differ only in the line they name or their timing are the same error", () => {
  expect(streak(["src/a.ts(3,9): error TS2322 [12.4ms]", "src/a.ts(14,2): error TS2322 [9ms]"]).count).toBe(2);
});

test("a different file or count is a different error", () => {
  expect(streak(["not found: /app/migrations/001.sql", "not found: /app/migrations/002.sql"]).count).toBe(1);
  expect(streak(["12 tests failed", "3 tests failed"]).count).toBe(1);
});

test("a difference after a long shared start still tells two errors apart", () => {
  const banner = "PASSED a test\n".repeat(1_000);
  expect(streak([`${banner}FAIL first`, `${banner}FAIL second`]).count).toBe(1);
});

test("a gap of exactly five minutes keeps the streak and a longer one starts it over", () => {
  const counts = new Map<string, ErrorCount>();
  bumpErrorCount(counts, "k", "a", T0);
  expect(bumpErrorCount(counts, "k", "a", T0 + DECAY_MS).count).toBe(2);
  expect(bumpErrorCount(counts, "k", "a", T0 + 2 * DECAY_MS + 1).count).toBe(1);
});

test("the note is empty until one error has come back three times, then names it and architect", () => {
  expect(breakerNote(streak(["a", "a"]))).toBe("");
  expect(breakerNote(streak(["a", "b", "c", "d"]))).toBe("");
  expect(breakerNote(streak(["no such column", "no such column", "no such column"]))).toBe(
    "The same error has come back 3 times in a row, each within five minutes of the last: no such column. Stop repeating the attempt: change the approach, or get a diagnosis from architect. Without the Agent tool, stop and report the attempts to the session that delegated to you.",
  );
});

test("the note flattens newlines and quotes at most 160 characters of the error", () => {
  const error = `line one\nline two\n${"x".repeat(200)}`;
  expect(breakerNote(streak([error, error, error]))).toContain(`of the last: line one line two ${"x".repeat(142)}. Stop`);
});
