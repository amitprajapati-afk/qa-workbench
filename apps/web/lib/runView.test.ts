import { describe, expect, it } from "vitest";
import { banners, buildRunBody, costLabel, errorFromResponse, queueLabel } from "./runView";

describe("buildRunBody", () => {
  it("project mode sends project and env, not url", () => {
    expect(buildRunBody({ mode: "project", prompt: " go ", project: "shop", env: "uat", url: "https://x.test" })).toEqual({
      prompt: "go",
      project: "shop",
      env: "uat",
    });
  });
  it("ad-hoc mode sends prompt and url only", () => {
    expect(buildRunBody({ mode: "adhoc", prompt: "go", project: "shop", env: "uat", url: " https://x.test " })).toEqual({
      prompt: "go",
      url: "https://x.test",
    });
  });
});

describe("banners", () => {
  it("production shows the approval banner", () => {
    expect(banners({ envKind: "production", readOnly: false })).toEqual([
      { tone: "production", text: "PRODUCTION — mutating steps need your approval" },
    ]);
  });
  it("read-only production shows both", () => {
    const b = banners({ envKind: "production", readOnly: true });
    expect(b.map((x) => x.tone)).toEqual(["production", "readonly"]);
    expect(b[1].text).toBe("READ-ONLY");
  });
  it("test env shows nothing", () => {
    expect(banners({ envKind: "test", readOnly: false })).toEqual([]);
  });
  it("no run shows nothing", () => {
    expect(banners(null)).toEqual([]);
  });
});

describe("costLabel", () => {
  it("is empty when cost is unknown", () => {
    expect(costLabel(undefined, false)).toBe("");
    expect(costLabel(0, false)).toBe("");
  });
  it("formats an exact cost", () => {
    expect(costLabel(0.4234, false)).toBe("$0.42");
  });
  it("flags an estimate", () => {
    expect(costLabel(0.4234, true)).toBe("~$0.42 (estimated)");
  });
  it("keeps small costs visible", () => {
    expect(costLabel(0.004, false)).toBe("$0.004");
  });
});

describe("queueLabel", () => {
  it("shows the position only while queued", () => {
    expect(queueLabel("queued", 2)).toBe("queued (#2)");
    expect(queueLabel("queued", null)).toBe("queued");
    expect(queueLabel("running", 2)).toBe("");
  });
});

describe("errorFromResponse", () => {
  it("returns the server's message (e.g. the cost-cap 429)", async () => {
    const res = new Response(JSON.stringify({ error: "daily cost cap of $20 reached" }), { status: 429 });
    expect(await errorFromResponse(res)).toBe("daily cost cap of $20 reached");
  });
  it("falls back to the status for a non-JSON body", async () => {
    const res = new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" });
    expect(await errorFromResponse(res)).toBe("502 Bad Gateway");
  });
});
