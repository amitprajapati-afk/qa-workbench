import { describe, it, expect } from "vitest";
import { safeEvent, persistRun, listRunsRedacted } from "./sinks.js";
import type { Run, WorkbenchEvent } from "./types.js";

const S = "fake-s3cret-VALUE";
const mkRun = (over: Partial<Run> = {}): Run =>
  ({ id: "r1", status: "passed", error: `bad ${S}`, steps: [{ index: 1, text: "t", status: "passed", note: `typed ${S}`, screenshot: "IMG" }], ...over }) as Run;

describe("safeEvent", () => {
  it("redacts events, including run.created", () => {
    const e = { type: "agent.text", runId: "r1", text: `x ${S}` } as WorkbenchEvent;
    expect(JSON.stringify(safeEvent(e, [S]))).not.toContain(S);
    const c = { type: "run.created", run: mkRun() } as WorkbenchEvent;
    expect(JSON.stringify(safeEvent(c, [S]))).not.toContain(S);
  });
  it("passes frame events untouched", () => {
    const f = { type: "frame", runId: "r1", data: "AAAA" } as WorkbenchEvent;
    expect(safeEvent(f, [S])).toBe(f);
  });
});

describe("persistRun", () => {
  it("writes a redacted snapshot and does not mutate the live run", async () => {
    const live = mkRun();
    let written = "";
    await persistRun(live, () => [S], async (_id, json) => { written = json; });
    expect(written).not.toContain(S);
    expect(written).not.toContain("IMG"); // passed run: screenshot stripped
    expect(live.error).toContain(S);
    expect(live.steps[0].screenshot).toBe("IMG");
  });
  it("snapshots synchronously: secrets removed after the call still yield a redacted file", async () => {
    const live = mkRun();
    let secrets = [S];
    let written = "";
    const p = persistRun(live, () => secrets, async (_id, json) => {
      await new Promise((r) => setTimeout(r, 5));
      written = json;
    });
    secrets = []; // e.g. final cleanup runs while this persist is still waiting
    live.error = "changed later";
    await p;
    expect(written).not.toContain(S);
    expect(written).toContain("[redacted]");
    expect(written).not.toContain("changed later");
  });
});

describe("listRunsRedacted", () => {
  it("redacts a FINISHED run (regression) and sorts newest first", () => {
    const a = mkRun({ id: "a", createdAt: 1 });
    const b = mkRun({ id: "b", createdAt: 2 });
    const out = listRunsRedacted([a, b], (id) => [S]);
    expect(out.map((r) => r.id)).toEqual(["b", "a"]);
    expect(JSON.stringify(out)).not.toContain(S);
    expect(a.error).toContain(S);
  });
});
