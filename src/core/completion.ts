export type Word = { text: string; description?: string };

export const SUBCOMMAND_WORDS: readonly Word[] = [
  { text: "stats", description: "Open the Stats page" },
  { text: "doctor", description: "Check the environment" },
  { text: "full", description: "Open the pane over the whole window" },
];

/** The words for the token starting at `start` when it fills /omca's subcommand, judged by the draft before it; after `full` only the pages are left. */
export function subcommandWords(text: string, start: number): readonly Word[] | undefined {
  const slot = /^\s*\/omca\s+(full\s+)?$/.exec(text.slice(0, start));
  if (slot === null) return undefined;
  return slot[1] === undefined ? SUBCOMMAND_WORDS : SUBCOMMAND_WORDS.filter(({ text: word }) => word !== "full");
}

/** The words that begin with the token, ignoring case, short of the one already typed in full. */
export const matching = (words: readonly Word[], token: string): Word[] =>
  words.filter(({ text }) => text.toLowerCase().startsWith(token.toLowerCase()) && text !== token);
