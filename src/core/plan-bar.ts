import { groupTasks, type NativeTask, type TaskGroup } from "./native-tasks.ts";
import type { Glyphs } from "./ui-kit.ts";
import { mergePieces, type Piece, type ThemeKey, TONE_KEYS } from "./visual.ts";

type State = TaskGroup["name"];

// Work done or under way stands tall and what is still to come lies low, so the edge between them reads without color.
const MARKS: Readonly<Record<State, { bar: string; ascii: string; color: ThemeKey }>> = {
  Done: { bar: "▆", ascii: "#", color: TONE_KEYS.ok },
  Running: { bar: "▆", ascii: ">", color: TONE_KEYS.active },
  Blocked: { bar: "▆", ascii: "x", color: TONE_KEYS.fail },
  Ready: { bar: "▂", ascii: "=", color: TONE_KEYS.info },
  Waiting: { bar: "▂", ascii: ".", color: TONE_KEYS.track },
};
const ORDER: readonly State[] = ["Done", "Running", "Blocked", "Ready", "Waiting"];

const STAGE_GAP = 2;
const MAX_SEGMENT = 8;

/** The run's tasks in stages: a task stands one stage after the latest task it waits for. */
export function stagesOf(tasks: readonly NativeTask[]): NativeTask[][] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const depths = new Map<string, number>();
  const depthOf = (task: NativeTask, above: ReadonlySet<string>): number => {
    const known = depths.get(task.id);
    if (known !== undefined) return known;
    const path = new Set([...above, task.id]);
    // A task list is a file anyone can write, so a circle of blockers ends where it closes.
    const before = task.blockedBy.flatMap((id) => (path.has(id) ? [] : (byId.get(id) ?? [])));
    const depth = before.reduce((most, one) => Math.max(most, depthOf(one, path) + 1), 0);
    depths.set(task.id, depth);
    return depth;
  };
  const stages: NativeTask[][] = [];
  for (const task of tasks) (stages[depthOf(task, new Set())] ??= []).push(task);
  return stages.filter((stage) => stage !== undefined);
}

/**
 * The plan as a bar at most `width` cells wide: a segment a task in its state's color, the stages set
 * apart, and the final task as a flag at the end. More tasks than fit share one bar in proportion.
 */
export function planBar(tasks: readonly NativeTask[], all: readonly NativeTask[], width: number, g: Glyphs): Piece[] {
  const isAscii = g.tier === "ascii";
  const groups = groupTasks(all);
  const stateOf = (task: NativeTask): State => groups.find((group) => group.tasks.some((one) => one.id === task.id))?.name ?? "Waiting";
  const segment = (state: State, cells: number): Piece => ({ text: (isAscii ? MARKS[state].ascii : MARKS[state].bar).repeat(cells), color: MARKS[state].color });
  const final = tasks.find((task) => task.isFinal);
  const flag: Piece[] = final === undefined ? [] : [{ text: " ".repeat(STAGE_GAP) }, { text: g.final, color: stateOf(final) === "Done" ? TONE_KEYS.ok : TONE_KEYS.plan }];
  const room = width - (final === undefined ? 0 : STAGE_GAP + 1);
  const stages = stagesOf(tasks.filter((task) => !task.isFinal)).map((stage) => stage.map(stateOf).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)));
  const count = stages.flat().length;
  if (count === 0 || room < 1) return flag.slice(1);
  const gaps = (stages.length - 1) * STAGE_GAP + (count - stages.length);
  const cells = Math.min(MAX_SEGMENT, Math.floor((room - gaps) / count));
  if (cells >= 1) {
    const bars = stages.flatMap((stage, at) => [...(at === 0 ? [] : [{ text: " ".repeat(STAGE_GAP) }]), ...stage.flatMap((state, index) => [...(index === 0 ? [] : [{ text: " " }]), segment(state, cells)])]);
    return [...bars, ...flag];
  }
  const states = stages.flat().sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  return [...mergePieces(Array.from({ length: Math.min(room, count) }, (_, at) => segment(states[Math.floor((at * count) / Math.min(room, count))] ?? "Waiting", 1))), ...flag];
}
