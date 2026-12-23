import type { ImageSource } from "claude-code";
import { type Host, reason } from "./host.ts";

type Kind = "bytes" | "file";

const kindOf = (source: ImageSource): Kind => ("file" in source ? "file" : "bytes");

// Long enough for the terminal to have drawn the first picture, or its alt, before the probe asks which.
const PROBE_MS = 300;

// Whether the terminal draws each kind of source, unknown until the first picture of that kind is
// probed. tmux and iTerm2 draw bytes but not a file, and tmux draws neither until its passthrough is on.
const drawn: Partial<Record<Kind, boolean>> = {};
const probing = new Set<Kind>();
let isPassthroughNoted = false;

/** Whether the terminal draws a picture from such a source; undefined until one was drawn and probed. */
export const drawsPictures = (source: ImageSource): boolean | undefined => drawn[kindOf(source)];

/** Asks once, after a drawing that holds the picture, whether the terminal drew it or only its alt. */
export function probePictures(host: Host, requestId: string, key: string, source: ImageSource): void {
  const kind = kindOf(source);
  if (drawn[kind] !== undefined || probing.has(kind)) return;
  probing.add(kind);
  host.clock.after(PROBE_MS, async () => {
    try {
      const { deny, fix } = await host.ui.blit({ requestId, key, source });
      // Any other refusal, such as a picture scrolled out of view, says nothing about the terminal.
      if (deny === undefined) drawn[kind] = true;
      else if (/\balt\b/.test(deny)) {
        drawn[kind] = false;
        host.ui.invalidate();
      }
      if (fix === "tmux-passthrough" && !isPassthroughNoted) {
        isPassthroughNoted = true;
        host.ui.say("OMCA's pictures are held back by tmux. Turn on tmux's allow-passthrough and focus-events, then start a new session to see them.");
      }
    } catch (error) {
      host.log(`omca pictures: cannot tell whether the terminal draws them: ${reason(error)}`);
    } finally {
      probing.delete(kind);
    }
  });
}
