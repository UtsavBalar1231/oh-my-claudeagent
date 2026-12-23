import type { RenderElement } from "claude-code";
import { fitEnd } from "../../src/core/ui-kit.ts";
import { fitPieces } from "../../src/core/visual.ts";
import type { Host } from "../host.ts";
import { boxOf, frame, keyOf, show } from "../mascot-player.ts";
import type { View } from "../pane.ts";
import { label, muted } from "../rows.ts";
import { boxSize, Line } from "../ui.ts";

const SLEEPER = "oh-my-claudeagent:orchestrator";
const ID = "empty";
const BOX_ROWS = 3;
const GAP = 2;
const MIN_TEXT = 24;

/** A tab with nothing to show yet: a sleeping mascot, what the tab is for, and the one thing that fills it. */
export function Empty(host: Host, view: View, title: string, hint: string): RenderElement[] {
  const { kit, g, width } = view;
  const box = boxOf(BOX_ROWS);
  const { columns, rows } = boxSize(box);
  const hasRoom = width - columns - GAP >= MIN_TEXT && view.rows > rows;
  const mascot = hasRoom ? kit.mascot(SLEEPER, "idle", keyOf(ID), frame(), box) : null;
  show(host, kit, mascot === null ? [] : [{ id: ID, type: SLEEPER, state: "idle", box }]);
  const room = mascot === null ? width : width - columns - GAP;
  const words = [Line(kit, fitPieces([label(title)], room, g.ellipsis)), kit.Text({ color: muted("").color ?? "inactive", wrap: "wrap", children: [hint] })];
  if (mascot === null) return [kit.Text({ bold: true, children: [fitEnd(title, width, g.ellipsis)] }), ...words.slice(1)];
  return [kit.Box({ key: "empty", flexDirection: "row", columnGap: GAP, children: [kit.Box({ width: columns, flexShrink: 0, children: [mascot] }), kit.Box({ flexDirection: "column", width: room, children: words })] })];
}
