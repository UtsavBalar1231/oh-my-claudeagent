import { matching, subcommandWords } from "../src/core/completion.ts";
import type { Features } from "./dispatch.ts";

export const completion: Features = {
  "prompt.autocomplete": {
    post(_host, e, result) {
      const words = subcommandWords(e.text, e.start);
      if (words === undefined) return undefined;
      const mine = matching(words, e.token);
      return mine.length === 0 ? undefined : { suggestions: [...result.suggestions, ...mine] };
    },
  },
};
