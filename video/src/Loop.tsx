import { AbsoluteFill, interpolate, interpolateColors, Sequence, useCurrentFrame, useVideoConfig } from "remotion";
import { Caption } from "./components/Caption.tsx";
import { LottieClip } from "./components/LottieClip.tsx";
import { type ClipManifest, mark, type Rect, shownTarget, target } from "./footage.ts";
import { F1, F2, F3, F5, F6, P1 } from "./scenes/clips.ts";
import { aim, Canvas, marginCol, PANE_COL, paneCols, SETTLE, type Segment, Shot, Timed, timeline } from "./scenes/shot.tsx";
import { color, ease, mono, toFrames } from "./theme.ts";

export const LOOP = { width: 1200, height: 675, fps: 12 } as const;

/** `fps` is what the README WebP gives up when it is over budget. */
export type LoopProps = { fps: number };
export const LOOP_PROPS: LoopProps = { fps: LOOP.fps };

const CAPTION_SIZE = 30;
const STEPS = ["Plan", "Work", "Guard", "Proof"] as const;
type Step = (typeof STEPS)[number];

const WINDOW = { x: 28, y: 64, width: 1144, height: 488 } as const;
const PUSH = 0.7;
const TITLE_SECONDS = 2.4;
const IDENT_WIDTH = 1040;
const END_SECONDS = 4.5;
const INSTALL = "claude plugin install oh-my-claudeagent --marketplace UtsavBalar1231/oh-my-claudeagent";

type Shown = { text: string; from: number; to: number };
type Beat = { step?: Step; clip: ClipManifest; segments: readonly Segment[]; box: Rect; keyframes: Parameters<typeof Shot>[0]["keyframes"]; captions: readonly Shown[]; duration: number };

/** A window that shows `cols` columns from `left` and whole rows from `top`, as large as the stage allows. */
const framing = (clip: ClipManifest, { cols, top, left }: { cols: number; top: number; left: number }) => {
  const scale = Math.min(1, WINDOW.width / (cols * clip.cell.width));
  const width = cols * clip.cell.width * scale;
  const rows = Math.floor(WINDOW.height / (clip.cell.height * scale));
  const height = rows * clip.cell.height * scale;
  const box = { x: Math.round((LOOP.width - width) / 2), y: Math.round(WINDOW.y + (WINDOW.height - height) / 2), width, height };
  return { box, view: aim(clip, box, { scale, top, left }) };
};

// clip-plain-stop and clip-refusal share the prompt, the grid and the font, so one framing holds both.
const SESSION = { cols: P1.width / P1.cell.width, top: target(P1, "claim-line").row - 4, left: marginCol(P1) };

/** Plain Claude Code claims the work is done, and its own grep lists the tasks still open. */
const claim = (fps: number): Beat => {
  const t = timeline(P1, fps);
  const { box, view } = framing(P1, SESSION);
  const read = mark(P1, "claim-done") + t.seconds(1.6);
  shownTarget(P1, "claim-line", read);
  t.play(mark(P1, "claim-done") - t.seconds(1.2), read);
  const listed = mark(P1, "open-tasks") + t.seconds(0.6);
  shownTarget(P1, "open-list", listed);
  const list = t.play(mark(P1, "open-tasks") - t.seconds(0.1), listed);
  t.hold(listed, 2.6);
  return {
    clip: P1,
    segments: t.segments,
    box,
    keyframes: [{ ...view, frame: 0, target: "claim-line" }],
    captions: [
      { text: "Claude says the work is done.", from: toFrames(1.2, fps), to: list.start },
      { text: "Eight tasks are still open.", from: list.start, to: t.duration },
    ],
    duration: t.duration,
  };
};

/** The same claim with OMCA: the session is sent back to the open task. */
const answer = (fps: number): Beat => {
  const t = timeline(F1, fps);
  const { box, view } = framing(F1, SESSION);
  const from = mark(F1, "stop-feedback");
  const to = target(F1, "stop-line").to - SETTLE;
  t.play(from, to);
  t.hold(to, 1.6);
  return { clip: F1, segments: t.segments, box, keyframes: [{ ...view, frame: 0, target: "stop-line" }], captions: [{ text: "OMCA sends it back.", from: 0, to: t.duration }], duration: t.duration };
};

/** A slash command being typed at the prompt, `cols` wide so the text is large and the menu's descriptions stay out. */
const typed = (step: Step, clip: ClipManifest, cols: number, text: string, seconds: number) => (fps: number): Beat => {
  const t = timeline(clip, fps);
  const { box, view } = framing(clip, { cols, top: clip.grid.rows - 14, left: marginCol(clip) });
  const done = mark(clip, "cmd-typed");
  t.play(done - t.seconds(seconds), done + 2);
  t.hold(done + 2, 0.7);
  return { step, clip, segments: t.segments, box, keyframes: [{ ...view, frame: 0 }], captions: [{ text, from: 0, to: t.duration }], duration: t.duration };
};

/** The planner's question and the answer to it. */
const ask = (fps: number): Beat => {
  const t = timeline(F2, fps);
  const { box, view } = framing(F2, { cols: 90, top: target(F2, "question").row - 7, left: marginCol(F2) });
  const asked = mark(F2, "dialog") + t.seconds(1.8);
  const key = mark(F2, "key-choice");
  shownTarget(F2, "question", asked);
  t.play(mark(F2, "dialog"), asked);
  t.play(key - t.seconds(0.3), key + t.seconds(0.8));
  return { step: "Plan", clip: F2, segments: t.segments, box, keyframes: [{ ...view, frame: 0, target: "question" }], captions: [{ text: "It asks before it builds.", from: 0, to: t.duration }], duration: t.duration };
};

/** The finished plan and the command that starts it. */
const ready = (fps: number): Beat => {
  const t = timeline(F2, fps);
  const at = mark(F2, "ready");
  const { box, view } = framing(F2, { cols: 95, top: shownTarget(F2, "ready-row", at).row - 14, left: marginCol(F2) });
  t.play(at - t.seconds(1), at + t.seconds(0.6));
  t.hold(at + t.seconds(0.6), 1.4);
  return { step: "Plan", clip: F2, segments: t.segments, box, keyframes: [{ ...view, frame: 0, target: "ready-row" }], captions: [{ text: "Every task gets its own check.", from: 0, to: t.duration }], duration: t.duration };
};

/** Three agents at work in the OMCA pane. */
const work = (fps: number): Beat => {
  const t = timeline(F3, fps);
  const { box, view } = framing(F3, { cols: paneCols(F3), top: 0, left: PANE_COL });
  // Past the fix, so the test that failed is seen to run again and pass.
  const from = mark(F3, "lanes") + t.seconds(2.2);
  const to = from + t.seconds(4.4);
  shownTarget(F3, "lane-head", to);
  t.play(from, to);
  return { step: "Work", clip: F3, segments: t.segments, box, keyframes: [{ ...view, frame: 0, target: "lane-head" }], captions: [{ text: "Agents build it. You watch.", from: 0, to: t.duration }], duration: t.duration };
};

/** A hard reset over uncommitted work is refused. */
const guard = (fps: number): Beat => {
  const t = timeline(F5, fps);
  const refused = mark(F5, "refused");
  const { box, view } = framing(F5, { cols: 78, top: shownTarget(F5, "refusal-row", refused).row - 5, left: marginCol(F5) });
  const to = Math.min(mark(F5, "kept") + t.seconds(1.2), target(F5, "refusal-row").to - SETTLE);
  t.play(refused - t.seconds(0.9), to);
  t.hold(to, 1);
  return { step: "Guard", clip: F5, segments: t.segments, box, keyframes: [{ ...view, frame: 0, target: "refusal-row" }], captions: [{ text: "Commands that destroy work are refused.", from: 0, to: t.duration }], duration: t.duration };
};

/** The run's last task has no verdict, then the same page after the tests pass. */
const proof = (fps: number): Beat => {
  const t = timeline(F6, fps);
  const { box, view } = framing(F6, { cols: 60, top: 0, left: PANE_COL });
  const none = mark(F6, "no-verdict");
  const asked = none + t.seconds(2.2);
  shownTarget(F6, "no-verdict-row", asked);
  t.play(none, asked);
  const settled = mark(F6, "passed") + t.seconds(1);
  shownTarget(F6, "passed-row", settled);
  const passed = t.play(mark(F6, "passed"), settled);
  t.hold(settled, 2.6);
  return {
    step: "Proof",
    clip: F6,
    segments: t.segments,
    box,
    keyframes: [{ ...view, frame: 0, target: "no-verdict-row" }],
    captions: [
      { text: "The last task waits for proof.", from: 0, to: passed.start },
      { text: "Done means proven.", from: passed.start, to: t.duration },
    ],
    duration: t.duration,
  };
};

export const loopPlan = (fps: number) => {
  const title = toFrames(TITLE_SECONDS, fps);
  let end = 0;
  const place = (beat: Beat) => {
    const start = end;
    end += beat.duration;
    return { ...beat, start };
  };
  const opening = [claim, answer].map((beat) => place(beat(fps)));
  const titleStart = end;
  end += title;
  const run = [typed("Plan", F2, 67, "Say what you want.", 1.4), ask, ready, typed("Work", F3, 39, "Start the run.", 0.8), work, guard, proof].map((beat) => place(beat(fps)));
  const close = { start: end, duration: toFrames(END_SECONDS, fps) };
  return { opening, title: { start: titleStart, duration: title }, run, close, duration: end + close.duration };
};

const line = { fontFamily: mono, lineHeight: 1, textAlign: "center", whiteSpace: "nowrap" } as const;

/** The four steps, the current one dark and the rest faded. */
const Steps = ({ current }: { current: Step }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const at = STEPS.indexOf(current);
  const on = interpolate(frame, [0, toFrames(0.3, fps)], [0, 1], { extrapolateRight: "clamp" });
  return (
    <div style={{ position: "absolute", left: 0, right: 0, top: 22, display: "flex", justifyContent: "center", gap: 18, ...line, fontSize: 24 }}>
      {STEPS.map((step, index) => (
        <span key={step} style={{ display: "flex", gap: 18, color: index === at ? interpolateColors(on, [0, 1], ["#94897a", color.title]) : index < at ? color.caption : "#94897a", fontWeight: index === at ? 600 : 400 }}>
          {index > 0 ? <span style={{ color: "#94897a", fontWeight: 400 }}>→</span> : null}
          {step}
        </span>
      ))}
    </div>
  );
};

const Played = ({ beat }: { beat: Beat }) => (
  <>
    <Shot clip={beat.clip} box={beat.box} keyframes={beat.keyframes} segments={beat.segments} />
    {beat.step === undefined ? null : <Steps current={beat.step} />}
    {beat.captions.map(({ text, from, to }) => (
      <Timed key={text} from={from} duration={to - from}>
        <Caption text={text} size={CAPTION_SIZE} />
      </Timed>
    ))}
  </>
);

/** The mascots, the name and what it is. */
const Title = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const shown = interpolate(frame, [0, toFrames(PUSH, fps)], [0, 1], { extrapolateRight: "clamp", easing: ease.entrance });
  return (
    <AbsoluteFill>
      <div style={{ position: "absolute", left: (LOOP.width - IDENT_WIDTH) / 2, top: 110, width: IDENT_WIDTH, height: IDENT_WIDTH * (540 / 1920) }}>
        <LottieClip file="lottie/omca-ident.json" playbackRate={(60 / fps) * 1.4} />
      </div>
      <div style={{ position: "absolute", left: 0, right: 0, top: 400, opacity: shown, ...line, color: color.title }}>
        <div style={{ fontSize: 60 }}>oh-my-claudeagent</div>
        <div style={{ fontSize: 28, marginTop: 28 }}>Claude Code, with receipts.</div>
      </div>
    </AbsoluteFill>
  );
};

/** How to get it and the two commands that start it. */
const Close = () => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const shown = (delay: number) => interpolate(frame, [toFrames(delay, fps), toFrames(delay + 0.4, fps)], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const row = (delay: number, label: string, code: string) => (
    <div style={{ opacity: shown(delay), marginTop: 44 }}>
      <div style={{ ...line, fontSize: 24, color: color.caption }}>{label}</div>
      <div style={{ display: "inline-block", marginTop: 16, padding: "18px 26px", borderRadius: 10, background: "#000", color: "#fff", ...line, fontSize: 20 }}>{code}</div>
    </div>
  );
  return (
    <AbsoluteFill style={{ textAlign: "center" }}>
      <div style={{ ...line, fontSize: 40, color: color.title, marginTop: 84, opacity: shown(0) }}>Try it</div>
      {row(0.2, "Install", INSTALL)}
      {row(0.6, "Plan", "/oh-my-claudeagent:plan add rate limiting to the login endpoint")}
      {row(1, "Run", "/oh-my-claudeagent:start-work")}
    </AbsoluteFill>
  );
};

/** One run from the problem to the proof: the claim, the answer, the title, the four steps, and how to start. */
export const Loop = () => {
  const { fps } = useVideoConfig();
  const story = loopPlan(fps);
  return (
    <Canvas>
      {[...story.opening, ...story.run].map((beat) => (
        <Sequence key={beat.start} from={beat.start} durationInFrames={beat.duration} premountFor={fps}>
          <Played beat={beat} />
        </Sequence>
      ))}
      <Sequence from={story.title.start} durationInFrames={story.title.duration} premountFor={fps}>
        <Title />
      </Sequence>
      <Sequence from={story.close.start} durationInFrames={story.close.duration} premountFor={fps}>
        <Close />
      </Sequence>
    </Canvas>
  );
};
