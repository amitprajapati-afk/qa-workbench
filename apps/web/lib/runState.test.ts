import { describe, expect, it } from "vitest";
import {
  adoptRun, hydrateOthers, initialState, isBusy, isStaleDecision404, reduceEvent, stopTarget, syncMine,
  type WorkbenchState,
} from "./runState";
import type { Run, WorkbenchEvent } from "./useWorkbench";

const mk = (id: string, over: Partial<Run> = {}): Run => ({
  id, project: "shop", env: "uat", envKind: "test", readOnly: false, url: "https://x.test", user: "u",
  prompt: "p", status: "running", steps: [{ index: 1, text: "s", status: "pending" }], createdAt: 1, ...over,
});
const MINE = "mine0001";
const THEIRS = "other002";
const mineState = (): WorkbenchState => adoptRun(initialState, mk(MINE));
const apply = (s: WorkbenchState, e: WorkbenchEvent) => reduceEvent(s, e, MINE);

describe("reduceEvent: other runs are ignored", () => {
  const events: WorkbenchEvent[] = [
    { type: "run.cost", runId: THEIRS, costUsd: 9 },
    { type: "approval.requested", runId: THEIRS, index: 1 },
    { type: "frame", runId: THEIRS, data: "jpegdata" },
    { type: "step", runId: THEIRS, step: { index: 1, text: "s", status: "failed" } },
    { type: "plan", runId: THEIRS, steps: [{ index: 1, text: "x", status: "pending" }, { index: 2, text: "y", status: "pending" }] },
    { type: "log", runId: THEIRS, level: "info", message: "hi" },
    { type: "agent.text", runId: THEIRS, text: "hello" },
    { type: "agent.tool", runId: THEIRS, name: "t", input: {} },
    { type: "run.queued", runId: THEIRS, position: 3 },
  ];
  it.each(events.map((e) => [e.type, e] as const))("%s from another run changes nothing", (_t, e) => {
    const before = mineState();
    // (a queue position is remembered per runId in seenQueue, but nothing user-visible changes)
    expect({ ...apply(before, e), seenQueue: {} }).toEqual(before);
  });
  it("another run's status does not touch my run or clear my approval / queue state", () => {
    let s = mineState();
    s = apply(s, { type: "approval.requested", runId: MINE, index: 1 });
    s = apply(s, { type: "run.status", runId: THEIRS, status: "passed" });
    expect(s.pendingApproval).toBe(1);
    expect(s.run?.status).toBe("running");
  });
  it("another run's run.created does not replace my run or clear my approvals", () => {
    let s = mineState();
    s = apply(s, { type: "approval.requested", runId: MINE, index: 1 });
    s = apply(s, { type: "run.created", run: mk(THEIRS, { status: "queued" }) });
    expect(s.run?.id).toBe(MINE);
    expect(s.pendingApproval).toBe(1);
    expect(s.others.map((o) => o.id)).toEqual([THEIRS]);
  });
  it("events are ignored entirely when I have no run", () => {
    const s = reduceEvent(initialState, { type: "run.cost", runId: THEIRS, costUsd: 5 }, null);
    expect(s).toEqual(initialState);
    expect(reduceEvent(initialState, { type: "frame", runId: THEIRS, data: "x" }, null).frame).toBeNull();
  });
});

describe("reduceEvent: my run is applied", () => {
  it("cost, approval, frame, step, plan, status, logs", () => {
    let s = mineState();
    s = apply(s, { type: "run.cost", runId: MINE, costUsd: 0.42 });
    expect(s.run?.costUsd).toBe(0.42);
    s = apply(s, { type: "approval.requested", runId: MINE, index: 1 });
    expect(s.pendingApproval).toBe(1);
    s = apply(s, { type: "frame", runId: MINE, data: "f" });
    expect(s.frame).toBe("f");
    s = apply(s, { type: "plan", runId: MINE, steps: [{ index: 1, text: "a", status: "pending" }, { index: 2, text: "b", status: "pending" }] });
    expect(s.run?.steps).toHaveLength(2);
    s = apply(s, { type: "step", runId: MINE, step: { index: 2, text: "b", status: "passed" } });
    expect(s.run?.steps[1].status).toBe("passed");
    s = apply(s, { type: "agent.text", runId: MINE, text: "t" });
    s = apply(s, { type: "agent.tool", runId: MINE, name: "n", input: { a: 1 } });
    s = apply(s, { type: "log", runId: MINE, level: "info", message: "m" });
    expect(s.log.map((l) => l.kind)).toEqual(["text", "tool", "log"]);
    s = apply(s, { type: "run.status", runId: MINE, status: "failed", error: "boom" });
    expect(s.run).toMatchObject({ status: "failed", error: "boom" });
    expect(s.pendingApproval).toBeNull();
  });
  it("run.created for my id (arriving before or after the 201) is idempotent", () => {
    let s = apply(initialState, { type: "run.created", run: mk(MINE) });
    const withLog = apply(s, { type: "log", runId: MINE, level: "info", message: "m" });
    expect(apply(withLog, { type: "run.created", run: mk(MINE) }).log).toHaveLength(1);
  });
  it("a run.created that arrives before the id is known lands in others, and adoption removes it", () => {
    let s = reduceEvent(initialState, { type: "run.created", run: mk(MINE, { status: "queued" }) }, null);
    expect(s.run).toBeNull();
    expect(s.others.map((o) => o.id)).toEqual([MINE]);
    s = adoptRun(s, mk(MINE, { status: "queued" }));
    expect(s.others).toEqual([]);
    expect(s.run?.id).toBe(MINE);
  });
});

describe("others list", () => {
  it("tracks other runs' status and drops them when terminal", () => {
    let s = apply(mineState(), { type: "run.created", run: mk(THEIRS, { status: "queued", user: "bob" }) });
    s = apply(s, { type: "run.status", runId: THEIRS, status: "running" });
    expect(s.others[0]).toMatchObject({ id: THEIRS, status: "running", user: "bob" });
    s = apply(s, { type: "run.status", runId: THEIRS, status: "passed" });
    expect(s.others).toEqual([]);
  });
  it("hydrate keeps only non-terminal runs that are not mine", () => {
    const s = hydrateOthers(initialState, [mk(MINE), mk(THEIRS), mk("done0003", { status: "passed" })], MINE);
    expect(s.others.map((o) => o.id)).toEqual([THEIRS]);
  });
  it("syncMine only replaces my run", () => {
    const s = mineState();
    expect(syncMine(s, [mk(MINE, { status: "planning" }), mk(THEIRS)], MINE).run?.status).toBe("planning");
    expect(syncMine(s, [mk(THEIRS, { status: "planning" })], MINE)).toEqual(s);
  });
});

describe("stop / busy", () => {
  it("Stop targets only my non-terminal run", () => {
    expect(stopTarget(MINE, mk(MINE))).toBe(MINE);
    expect(stopTarget(MINE, mk(THEIRS))).toBeNull();
    expect(stopTarget(null, mk(THEIRS))).toBeNull();
    expect(stopTarget(MINE, mk(MINE, { status: "passed" }))).toBeNull();
    expect(stopTarget(MINE, null)).toBeNull();
  });
  it("busy derives from my run only: others never make me busy", () => {
    const s = apply(initialState, { type: "run.created", run: mk(THEIRS, { status: "running" }) });
    expect(isBusy(s.run)).toBe(false);
    expect(isBusy(mk(MINE))).toBe(true);
    expect(isBusy(mk(MINE, { status: "error" }))).toBe(false);
  });
});

describe("approve/reject 404 handling", () => {
  it("ignores a 404 only after a decision on the same step succeeded", () => {
    const decided = new Set(["r:1"]);
    expect(isStaleDecision404(404, "r:1", decided)).toBe(true);
    expect(isStaleDecision404(404, "r:2", decided)).toBe(false);
    expect(isStaleDecision404(500, "r:1", decided)).toBe(false);
  });
});

describe("queue position for my run that was broadcast before adoption", () => {
  it("is kept per unknown runId and applied when the run is adopted", () => {
    let s = reduceEvent(initialState, { type: "run.queued", runId: MINE, position: 2 }, null);
    s = reduceEvent(s, { type: "run.queued", runId: MINE, position: 1 }, null);
    s = reduceEvent(s, { type: "run.queued", runId: THEIRS, position: 5 }, null);
    expect(s.queuePosition).toBeNull();
    s = adoptRun(s, mk(MINE, { status: "queued" }));
    expect(s.queuePosition).toBe(1);
  });
  it("is not applied if the run already left the queue, and is dropped on status change", () => {
    let s = reduceEvent(initialState, { type: "run.queued", runId: MINE, position: 2 }, null);
    expect(adoptRun(s, mk(MINE, { status: "running" })).queuePosition).toBeNull();
    s = reduceEvent(s, { type: "run.status", runId: MINE, status: "running" }, null);
    expect(adoptRun(s, mk(MINE, { status: "queued" })).queuePosition).toBeNull();
  });
});
