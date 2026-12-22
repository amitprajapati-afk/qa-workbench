import { describe, it, expect, vi } from "vitest";
import { makeFillSecret, type CdpConnect } from "./fillSecret.js";
import { newGuardState } from "./stepGuard.js";
import type { Project } from "./projects.js";
import type { Step } from "./types.js";

const VALUE = "p@ss-VALUE-123";
const project = { credentials: { password: "QA_PASS", missingvar: "QA_NOPE" } } as unknown as Project;

function fake(opts: { labelCount?: number; fillError?: Error } = {}) {
  const fills: Array<[string, string]> = [];
  const mkLoc = (kind: string, text: string, count: number) => ({
    count: async () => count,
    first: () => ({ fill: async (v: string) => { if (opts.fillError) throw opts.fillError; fills.push([`${kind}:${text}`, v]); } }),
  });
  const page = {
    getByLabel: (t: string) => mkLoc("label", t, opts.labelCount ?? 1),
    getByPlaceholder: (t: string) => mkLoc("placeholder", t, 1),
  };
  const close = vi.fn(async () => {});
  const connect: CdpConnect = vi.fn(async () => ({
    contexts: () => [{ pages: () => [{ stale: true }] }, { pages: () => [{ stale: true }, page] }],
    close,
  })) as unknown as CdpConnect;
  return { fills, close, connect };
}

function make(over: { steps?: Step[]; envKind?: "test" | "production"; readOnly?: boolean; halted?: boolean; project?: Project | undefined; env?: Record<string, string | undefined>; connect: CdpConnect }) {
  const state = newGuardState();
  state.halted = over.halted ?? false;
  const steps: Step[] = over.steps ?? [];
  return makeFillSecret({
    project: "project" in over ? over.project : project,
    getSteps: () => steps,
    getCtx: () => ({ envKind: over.envKind ?? "test", readOnly: over.readOnly ?? false, ...state }),
    cdpEndpoint: "http://127.0.0.1:1",
    env: over.env ?? { QA_PASS: VALUE },
    connect: over.connect,
  });
}
const text = (r: { content: Array<{ text: string }> }) => r.content.map((c) => c.text).join("\n");

describe("fill_secret", () => {
  it("fills by label on the newest page, never returns the value, disconnects", async () => {
    const f = fake();
    const r = await make({ connect: f.connect })({ label: "Password", secretName: "password" });
    expect(r.isError).toBeUndefined();
    expect(f.fills).toEqual([["label:Password", VALUE]]);
    expect(text(r)).not.toContain(VALUE);
    expect(f.close).toHaveBeenCalledTimes(1);
  });
  it("refuses a secret shorter than the redaction minimum, without connecting or echoing it", async () => {
    const f = fake();
    const r = await make({ connect: f.connect, env: { QA_PASS: "ab1" } })({ label: "Password", secretName: "password" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("password");
    expect(text(r)).not.toContain("ab1");
    expect(f.connect).not.toHaveBeenCalled();
    expect(f.fills).toEqual([]);
  });
  it("falls back to placeholder", async () => {
    const f = fake({ labelCount: 0 });
    const r = await make({ connect: f.connect })({ label: "Pw", secretName: "password" });
    expect(r.isError).toBeUndefined();
    expect(f.fills).toEqual([["placeholder:Pw", VALUE]]);
  });
  it("errors without echoing the value when no project / secret / env var", async () => {
    const f = fake();
    for (const [over, args] of [
      [{ project: undefined }, { label: "x", secretName: "password" }],
      [{}, { label: "x", secretName: "nope" }],
      [{}, { label: "x", secretName: "missingvar" }],
      [{ env: { QA_PASS: "" } }, { label: "x", secretName: "password" }],
    ] as const) {
      const r = await make({ connect: f.connect, ...over })(args);
      expect(r.isError).toBe(true);
      expect(text(r)).not.toContain(VALUE);
    }
    expect(f.connect).not.toHaveBeenCalled();
  });
  it("unknown secret error lists valid names only (no env var names or values)", async () => {
    const f = fake();
    const r = await make({ connect: f.connect })({ label: "x", secretName: "saucedemo_password" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("Valid secret names: password.");
    expect(text(r)).not.toContain("missingvar"); // env var unset -> not valid
    for (const s of [VALUE, "QA_PASS", "QA_NOPE"]) expect(text(r)).not.toContain(s);
  });
  it("scrubs the value from a fill failure and still disconnects", async () => {
    const f = fake({ fillError: new Error(`boom ${VALUE}`) });
    const r = await make({ connect: f.connect })({ label: "Password", secretName: "password" });
    expect(r.isError).toBe(true);
    expect(text(r)).not.toContain(VALUE);
    expect(f.close).toHaveBeenCalled();
  });
  it("is refused when the run is halted", async () => {
    const f = fake();
    const r = await make({ halted: true, connect: f.connect })({ label: "x", secretName: "password" });
    expect(r.isError).toBe(true);
    expect(f.connect).not.toHaveBeenCalled();
  });
  it("on production requires exactly one running step", async () => {
    const f = fake();
    const none = await make({ envKind: "production", connect: f.connect })({ label: "x", secretName: "password" });
    expect(none.isError).toBe(true);
    const ok = await make({ envKind: "production", steps: [{ index: 1, text: "login", status: "running" }], connect: f.connect })({ label: "x", secretName: "password" });
    expect(ok.isError).toBeUndefined();
  });
  it("on production refuses an uncleared mutating step", async () => {
    const f = fake();
    const r = await make({ envKind: "production", steps: [{ index: 1, text: "pay", status: "running", mutating: true }], connect: f.connect })({ label: "x", secretName: "password" });
    expect(r.isError).toBe(true);
    expect(f.connect).not.toHaveBeenCalled();
  });
  it("on readOnly env also requires a running step", async () => {
    const f = fake();
    const r = await make({ readOnly: true, connect: f.connect })({ label: "x", secretName: "password" });
    expect(r.isError).toBe(true);
  });
});
