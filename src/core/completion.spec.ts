import { expect, test } from "bun:test";
import { matching, SUBCOMMAND_WORDS, subcommandWords } from "./completion.ts";

const at = (draft: string) => subcommandWords(draft, draft.lastIndexOf(" ") + 1) !== undefined;

test("the token after /omca is a subcommand", () => {
  expect(at("/omca d")).toBe(true);
  expect(at("  /omca   st")).toBe(true);
  expect(at("/omca full d")).toBe(true);
});

test("no other token is an OMCA argument", () => {
  expect(at("/omca stats extra")).toBe(false);
  expect(at("tell /omca d")).toBe(false);
  expect(at("/omcax d")).toBe(false);
  expect(subcommandWords("/omca", 0)).toBeUndefined();
});

test("after full only the pages are offered, so full is never offered twice", () => {
  const words = (draft: string) => (subcommandWords(draft, draft.lastIndexOf(" ") + 1) ?? []).map((word) => word.text);
  expect(words("/omca f")).toEqual(["stats", "doctor", "full"]);
  expect(words("/omca full f")).toEqual(["stats", "doctor"]);
});

test("the words that begin with the token, case aside, leave out the one typed in full", () => {
  expect(matching(SUBCOMMAND_WORDS, "d").map((word) => word.text)).toEqual(["doctor"]);
  expect(matching(SUBCOMMAND_WORDS, "S").map((word) => word.text)).toEqual(["stats"]);
  expect(matching(SUBCOMMAND_WORDS, "stats")).toEqual([]);
  expect(matching(SUBCOMMAND_WORDS, "f").map((word) => word.text)).toEqual(["full"]);
  expect(matching(SUBCOMMAND_WORDS, "plan")).toEqual([]);
  expect(matching(SUBCOMMAND_WORDS, "x")).toEqual([]);
});
