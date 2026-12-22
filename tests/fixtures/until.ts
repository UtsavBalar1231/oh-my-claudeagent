// How long a wait may last before it is reported as stuck. No test passes or fails by being faster
// than this, so it is far above anything a loaded CI runner needs.
const STUCK_MS = 90_000;
const POLL_MS = 25;

/**
 * Waits until `probe` returns something truthy and returns it. A condition that never comes true
 * throws an error naming `what`, with `detail` when given.
 */
export async function until<T>(what: string, probe: () => T | Promise<T>, detail?: () => string, pollMs = POLL_MS): Promise<NonNullable<T>> {
  const stuckAt = Date.now() + STUCK_MS;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() >= stuckAt) throw new Error(`still waiting for ${what} after ${STUCK_MS / 1000} s${detail === undefined ? "" : `: ${detail()}`}`);
    await Bun.sleep(pollMs);
  }
}

/**
 * Gives something that must not happen a moment to happen. A slow machine can only make the check
 * that follows weaker, never make it fail. To wait for something that must happen, use `until`.
 */
export const graceForNothing = (): Promise<void> => Bun.sleep(50);
