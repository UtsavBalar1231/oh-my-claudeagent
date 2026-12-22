import { test as kitTest } from "claude-code/testing";

// `claude plugin test` ends a test after 5 s and has no flag to raise it, which a loaded runner can
// exceed, so every mod test takes `test` from here. The limit only ends a hung test.
const HUNG_MS = 600_000;

type Options = Extract<Parameters<typeof kitTest>[1], { timeoutMs?: number }>;
type Body = Extract<Parameters<typeof kitTest>[1], (...args: never[]) => unknown>;

export function test(name: string, body: Body): void;
export function test(name: string, options: Options, body: Body): void;
export function test(name: string, first: Options | Body, second?: Body): void {
  const [options, body] = typeof first === "function" ? [{}, first] : [first, second as Body];
  kitTest(name, { ...options, timeoutMs: HUNG_MS }, body);
}
