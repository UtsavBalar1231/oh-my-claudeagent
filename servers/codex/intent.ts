import { join } from "node:path";
import { isPauseRequest } from "../../src/core/stop-ledger.ts";
import type { Run } from "./state.ts";

type Intent = "plan" | "review" | "handoff" | "setup" | "start-work" | "status" | "edit" | "pause" | "work";

function pauseRequested(prompt: string): boolean {
  let fence = "";
  for (const raw of prompt.split(/\r?\n/)) {
    const line = raw.trim().toLowerCase().replaceAll("’", "'");
    if (line.startsWith(">")) continue;
    const marker = line.match(/^(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence)) fence = "";
      continue;
    }
    if (fence) continue;
    const prose = line.replace(/`[^`]*`|"[^"]*"|“[^”]*”|(?:^|\s)'[^']*'/g, " ");
    if (isPauseRequest(prose)) return true;
    for (const part of prose.split(/[.!?,;]+/)) {
      const instruction = part.trim().replace(/^(?:(?:please|can you|could you|would you|omca|and|then)\s+)+/, "");
      if (/^(?:pause|stop|cancel|halt)(?: (?:the |this |current |my )?(?:omca )?(?:run|work|implementation|execution|task|working|implementing))?(?: here| now| for now| please)*$/.test(instruction)) return true;
      if (/^(?:do not|don't|never) (?:continue|resume|start|proceed|implement|execute|make changes|edit)\b/.test(instruction)) return true;
      if (/^(?:review|inspect|analy[sz]e|audit)\b.*\bonly$|^(?:read[- ]only|only review)\b/.test(instruction)) return true;
    }
  }
  return false;
}

export function intent(prompt: string, phase?: Run["phase"]): Intent | undefined {
  const pause = pauseRequested(prompt);
  if (phase === "running" && pause) return "pause";
  const line = prompt.trim().split(/\r?\n/, 1)[0]?.slice(0, 2048).toLowerCase()
    .replace(/[’]/g, "'").replace(/\s+/g, " ").trim() ?? "";
  if (!line || /^(?:[>"'`]|\$oh-my-codex-agent:)/.test(line)) return;
  const request = line.replace(/^(?:(?:please|can you|could you|would you|let's|lets|omca|use omca to)[,:]? )+/, "");
  if (/^(?:review|audit|critique)\b|^(?:do|perform|run) (?:a )?(?:code |plan )?review\b/.test(request)) return "review";
  if (pause) return;
  if (/^(?:show (?:me )?(?:the )?(?:tasks|agents|checks|checklist)|what failed|which checks failed|what (?:is|are) .*(?:doing|working on))\b/.test(request)) return "status";
  if (/^(?:move|block|unblock|reorder|prioriti[sz]e|mark|skip) (?:task |step )?#?\d+\b/.test(request)) return "edit";
  if (/^(?:plan\b|(?:write|make|create|draft|prepare|design|give me) (?:an? |the )?(?:implementation |migration |work )?plan\b)/.test(request)) return "plan";
  if (/^(?:(?:write|make|create|prepare|give me) (?:a )?)?hand[ -]?off\b/.test(request)) return "handoff";
  if (/^(?:(?:set up|setup|diagnose|configure|check) (?:omca|oh-my-codex-agent)\b|omca (?:setup|doctor)\b)/.test(line.replace(/^please /, ""))) return "setup";
  if (/^(?:status|progress|what(?:'s| is) (?:the )?(?:omca )?(?:status|progress)|show (?:me )?(?:the )?(?:run |omca )?(?:status|progress))[?.!]*$/.test(request) && (phase || /omca/.test(line))) return "status";
  if (/\b(?:do not|don't|never|no changes|read[- ]only|without (?:editing|implementing)|plan only|just explain|dry[- ]run)\b/i.test(prompt.replaceAll("’", "'"))) return;
  if (/^(?:continue|resume|keep going|carry on|pick (?:it|this) up)(?: (?:the |this )?(?:omca )?(?:run|work|plan))?(?: if (?:there is |there's )?anything (?:is )?left)?[.!]*$/.test(request)) {
    return phase === "running" || phase === "paused" ? "start-work" : undefined;
  }
  if (/^(?:(?:implement|execute|apply|start|run|carry out) (?:the |this |our |that )?(?:approved |implementation |omca )?plan\b|start[- ]work\b)/.test(request)) return "start-work";
  if (/^(?:fix|implement|debug|refactor|build|add|migrate|update|test|verify)\s+\S/.test(request)) return "work";
  return;
}

export function guidance(route: Exclude<Intent, "pause">): string {
  if (route === "edit") return "Read omca_status first. For automatic work edit update_plan only, preserving IDs, completed steps and dependency order. Use pending with [blocked] for blockers. Never start or resume. For managed work use only supported runner transitions and mirror them. Clarify ambiguous edits.";
  if (route === "status") return "OMCA status request. Read omca_status for this checkout and report progress without starting or resuming work.";
  if (route === "work") return "OMCA work request. For multi-step work use update_plan. Interview before open design decisions. Follow scope and verify changes. Do not create a managed run for ordinary work.";
  const file = join(import.meta.dir, "..", "skills", route, "SKILL.md");
  return `OMCA detected ${route}. If this matches the user's request, read and follow ${JSON.stringify(file)}. Respect native permissions and plan mode. Never start or resume a run without a direct user request.`;
}
