export type ErrorCount = { count: number; lastFailureAt: number; error: string };

export const DECAY_MS = 300_000;
const BREAKER_AT = 3;
const SUMMARY_CHARS = 160;
const COMPARED_CHARS = 4000;

// Line numbers, timings and process ids differ between two runs of one failure, so digits compare equal.
const comparable = (error: string): string => error.slice(0, COMPARED_CHARS).replace(/\d+(?:\.\d+)?/g, "#");

/** Counts one failure under `key`. A different error, or a gap longer than the decay window, starts over. */
export function bumpErrorCount(counts: Map<string, ErrorCount>, key: string, error: string, now: number): ErrorCount {
  const previous = counts.get(key);
  const isRepeat = previous !== undefined && now - previous.lastFailureAt <= DECAY_MS && comparable(previous.error) === comparable(error);
  const entry = { count: (isRepeat ? previous.count : 0) + 1, lastFailureAt: now, error: error.slice(0, COMPARED_CHARS) };
  counts.set(key, entry);
  return entry;
}

/** The stuck-loop note from the third time one error comes back; empty before. */
export function breakerNote({ count, error }: ErrorCount): string {
  if (count < BREAKER_AT) return "";
  const summary = error.replaceAll("\n", " ").slice(0, SUMMARY_CHARS);
  return `The same error has come back ${count} times in a row, each within five minutes of the last: ${summary}. Stop repeating the attempt: change the approach, or get a diagnosis from architect. Without the Agent tool, stop and report the attempts to the session that delegated to you.`;
}
