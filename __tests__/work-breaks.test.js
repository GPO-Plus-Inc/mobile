// Break history reads GET /v1/work-sessions breaksToday (contract WorkBreak):
//   { started_at, ended_at, kind: "lunch" | "break" }
// The card used to read break_type / break_start / break_end / total_duration / status,
// which that payload does not have. Lunch rendered as "Break", the clock as "Invalid Date",
// and the length as "0m" even for a real span.
jest.mock("lucide-react-native", () =>
  new Proxy({}, { get: (_, n) => (n === "__esModule" ? false : () => null) }),
);

import React from "react";
import renderer from "react-test-renderer";
import { BreakHistoryCard } from "../src/components/JobsScreen/BreakHistoryCard";
import { formatDuration, formatTime } from "../src/utils/jobHelpers";
import { presentBreaksToday, presentWorkBreak } from "../src/utils/workBreaks";

const LUNCH_START = "2026-12-17T18:00:00.000Z";
const LUNCH_END = "2026-12-17T18:00:25.000Z";
const BREAK_START = "2026-12-17T19:00:00.000Z";
const BREAK_END = "2026-12-17T19:10:00.000Z";

// The shape workSessionController and openapi WorkBreak actually return.
const lunch = { started_at: LUNCH_START, ended_at: LUNCH_END, kind: "lunch" };
const rest = { started_at: BREAK_START, ended_at: BREAK_END, kind: "break" };

function collectText(node, out = []) {
  if (node == null) return out;
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) node.forEach((child) => collectText(child, out));
  else if (node.children) collectText(node.children, out);
  return out;
}

function renderHistory(breaksToday) {
  let tree;
  renderer.act(() => {
    tree = renderer.create(
      <BreakHistoryCard
        showBreakHistory
        toggleBreakHistory={() => {}}
        breaksToday={breaksToday}
      />,
    );
  });
  return collectText(tree.toJSON());
}

describe("WorkBreak display (type, time, duration)", () => {
  test("a contract lunch is Lunch, with a real clock time and the 25 second span", () => {
    const view = presentWorkBreak(lunch);
    expect(lunch.break_type).toBeUndefined();
    expect(lunch.break_start).toBeUndefined();
    expect(lunch.break_end).toBeUndefined();
    expect(lunch.total_duration).toBeUndefined();
    expect(view.kind).toBe("lunch");
    expect(view.label).toBe("Lunch");
    expect(view.startText).toBe(formatTime(LUNCH_START));
    expect(view.endText).toBe(formatTime(LUNCH_END));
    expect(view.startText).not.toMatch(/invalid/i);
    expect(view.endText).not.toMatch(/invalid/i);
    expect(view.durationSeconds).toBe(25);
    expect(view.durationText).toBe("25s");
    expect(view.statusLabel).toBe("Completed");
  });

  test("a contract break stays a break and a 10 minute span stays 10m", () => {
    const view = presentWorkBreak(rest);
    expect(view.kind).toBe("break");
    expect(view.label).toBe("Break");
    expect(view.durationSeconds).toBe(600);
    expect(view.durationText).toBe("10m");
    expect(view.startText).not.toMatch(/invalid/i);
  });

  test("the old field reads are what painted Invalid Date and zero minutes", () => {
    expect(String(new Date(lunch.break_start).toLocaleTimeString())).toMatch(/invalid date/i);
    const oldMinutes = Math.floor((Math.max(0, Number(lunch.total_duration) || 0) % 3600) / 60);
    expect(`${oldMinutes}m`).toBe("0m");
    expect(presentWorkBreak(lunch).durationText).not.toBe("0m");
  });

  test("an open lunch (ended_at null) is Active, with a start time and no end", () => {
    const open = { started_at: LUNCH_START, ended_at: null, kind: "lunch" };
    const now = Date.parse(LUNCH_START) + 40_000;
    const view = presentWorkBreak(open, { now });
    expect(view.label).toBe("Lunch");
    expect(view.active).toBe(true);
    expect(view.statusLabel).toBe("Active");
    expect(view.startText).toBe(formatTime(LUNCH_START));
    expect(view.startText).not.toMatch(/invalid/i);
    expect(view.endText).toBe("—");
    expect(view.durationText).toBe("Running…");
    expect(view.durationSeconds).toBe(40);
  });

  test("lunch and break in one list stay separate types", () => {
    const views = presentBreaksToday([lunch, rest]);
    expect(views.map((v) => v.label)).toEqual(["Lunch", "Break"]);
    expect(views.map((v) => v.kind)).toEqual(["lunch", "break"]);
  });

  test("a missing clock is an em dash, not Invalid Date, and a missing length is not 0m", () => {
    expect(formatTime(undefined)).toBe("—");
    expect(formatTime("not-a-date")).toBe("—");
    expect(formatTime(undefined)).not.toMatch(/invalid/i);
    const view = presentWorkBreak({ kind: "break", started_at: "nope", ended_at: "also-nope" });
    expect(view.startText).toBe("—");
    expect(view.endText).toBe("—");
    expect(view.durationText).toBe("—");
    expect(formatDuration(undefined)).toBe("—");
  });

  test("durations under a minute do not read as zero minutes", () => {
    expect(formatDuration(0)).toBe("0m");
    expect(formatDuration(0.4)).toBe("<1s");
    expect(formatDuration(1)).toBe("1s");
    expect(formatDuration(25)).toBe("25s");
    expect(formatDuration(59)).toBe("59s");
    expect(formatDuration(60)).toBe("1m");
    expect(formatDuration(90)).toBe("1m 30s");
    expect(formatDuration(600)).toBe("10m");
    expect(formatDuration(3720)).toBe("1h 2m");
    expect(formatDuration(3661)).toBe("1h 1m 1s");
    const subSecond = presentWorkBreak({
      started_at: LUNCH_START,
      ended_at: new Date(Date.parse(LUNCH_START) + 400).toISOString(),
      kind: "lunch",
    });
    expect(subSecond.label).toBe("Lunch");
    expect(subSecond.durationText).toBe("<1s");
    expect(subSecond.durationText).not.toBe("0m");
  });
});

describe("BreakHistoryCard", () => {
  test("shows Lunch and Break with their times and durations, never Invalid Date or 0m", () => {
    const texts = renderHistory([lunch, rest]);
    expect(texts).toContain("Lunch");
    expect(texts).toContain("Break");
    expect(texts).toContain("25s");
    expect(texts).toContain("10m");
    expect(texts).toContain(formatTime(LUNCH_START));
    expect(texts).toContain(formatTime(BREAK_END));
    expect(texts.join("\n")).not.toMatch(/invalid date/i);
    expect(texts).not.toContain("0m");
  });

  test("an in-progress lunch is labeled Lunch and Running, with a real start time", () => {
    const texts = renderHistory([{ started_at: LUNCH_START, ended_at: null, kind: "lunch" }]);
    expect(texts).toContain("Lunch");
    expect(texts.filter((t) => t === "Break")).toEqual([]);
    expect(texts).toContain("Active");
    expect(texts).toContain("Running…");
    expect(texts).toContain(formatTime(LUNCH_START));
    expect(texts).toContain("—");
    expect(texts.join("\n")).not.toMatch(/invalid date/i);
  });
});
