import { describe, it, expect } from "vitest";
import { collectSecrets, redact, redactDeep, sanitizeRunForPersist } from "./redact.js";
import type { Project } from "./projects.js";
import type { Run } from "./types.js";

describe("redact", () => {
  it("replaces every occurrence", () => {
    expect(redact("a SECRET b SECRET", ["SECRET"])).toBe("a [redacted] b [redacted]");
  });
  it("handles regex metacharacters in the secret", () => {
    expect(redact("pw=p@$$.w0rd(1) end", ["p@$$.w0rd(1)"])).toBe("pw=[redacted] end");
    expect(redact("pwXw0rd", ["p.w0rd"])).toBe("pwXw0rd");
  });
  it("ignores empty secrets", () => {
    expect(redact("hello", ["", "x"])).toBe("hello");
  });
  it("replaces longest first", () => {
    expect(redact("abc12345", ["abc", "abc12345"])).toBe("[redacted]");
  });
});

describe("redactDeep", () => {
  it("covers nested step notes and arrays without mutating the input", () => {
    const input = { steps: [{ note: "typed hunter2 ok", n: 1 }], tags: ["hunter2", 3, null] };
    const out = redactDeep(input, ["hunter2"]);
    expect(out).toEqual({ steps: [{ note: "typed [redacted] ok", n: 1 }], tags: ["[redacted]", 3, null] });
    expect(input.steps[0].note).toBe("typed hunter2 ok");
    expect(out).not.toBe(input);
  });
  it("returns the value untouched when there are no secrets", () => {
    const v = { a: "x" };
    expect(redactDeep(v, [])).toEqual(v);
  });
});

describe("collectSecrets", () => {
  it("reads only variables named in credentials and skips unset ones", () => {
    const project = { credentials: { user: "QA_USER", pass: "QA_PASS", gone: "QA_UNSET", empty: "QA_EMPTY" } } as unknown as Project;
    const env = { QA_USER: "alice", QA_PASS: "s3cret", QA_EMPTY: "", OTHER: "nope" };
    expect(collectSecrets(project, env).sort()).toEqual(["alice", "s3cret"]);
  });
  it("returns [] without a project", () => {
    expect(collectSecrets(undefined, { A: "b" })).toEqual([]);
  });
});

describe("sanitizeRunForPersist", () => {
  const mk = (status: Run["status"]) =>
    ({
      id: "r1", status, error: "failed with s3cret",
      steps: [{ index: 1, text: "x", status: "passed", note: "s3cret", screenshot: "AAA" }],
    }) as unknown as Run;
  it("redacts and strips screenshots on passed runs, leaving the live run intact", () => {
    const live = mk("passed");
    const out = sanitizeRunForPersist(live, ["s3cret"]);
    expect(out.error).toBe("failed with [redacted]");
    expect(out.steps[0].note).toBe("[redacted]");
    expect(out.steps[0].screenshot).toBeUndefined();
    expect(live.steps[0].screenshot).toBe("AAA");
    expect(live.error).toBe("failed with s3cret");
  });
  it("keeps screenshots on failed runs", () => {
    expect(sanitizeRunForPersist(mk("failed"), []).steps[0].screenshot).toBe("AAA");
  });
});
