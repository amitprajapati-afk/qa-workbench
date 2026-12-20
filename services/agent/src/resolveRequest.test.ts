import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveRequest, RequestError } from "./resolveRequest.js";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "rr-"));
  await writeFile(
    join(dir, "shop.json"),
    JSON.stringify({
      name: "shop",
      envs: {
        uat: { baseURL: "https://uat.example.com", kind: "test" },
        prod: { baseURL: "https://example.com", kind: "production", readOnly: true },
      },
    }),
  );
  await writeFile(join(dir, "broken.json"), "{ not json");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const req = (o: object) => ({ prompt: "p", ...o });

describe("resolveRequest", () => {
  it("resolves project + env", async () => {
    const r = await resolveRequest(dir, req({ project: "shop", env: "prod" }));
    expect(r.project?.name).toBe("shop");
    expect(r.envName).toBe("prod");
    expect(r.env.readOnly).toBe(true);
  });
  it("defaults to the first env of the project", async () => {
    const r = await resolveRequest(dir, req({ project: "shop" }));
    expect(r.envName).toBe("uat");
  });
  it("unknown project -> RequestError naming it", async () => {
    const e = await resolveRequest(dir, req({ project: "nope" })).catch((x) => x);
    expect(e).toBeInstanceOf(RequestError);
    expect(e.message).toBe('unknown project "nope"');
  });
  it("unknown env -> RequestError naming env and project", async () => {
    const e = await resolveRequest(dir, req({ project: "shop", env: "zzz" })).catch((x) => x);
    expect(e).toBeInstanceOf(RequestError);
    expect(e.message).toBe('unknown env "zzz" for project "shop"');
  });
  it("a broken project file surfaces the real error with the file name", async () => {
    const e = await resolveRequest(dir, req({ project: "broken" })).catch((x) => x);
    expect(e).toBeInstanceOf(RequestError);
    expect(e.message).toContain("broken.json");
    expect(e.message).not.toContain("unknown project");
  });
  it("invalid project name -> RequestError with the real message", async () => {
    const e = await resolveRequest(dir, req({ project: "../x" })).catch((x) => x);
    expect(e).toBeInstanceOf(RequestError);
    expect(e.message).toMatch(/invalid project name/);
  });
  it("ad-hoc url -> production, not read-only", async () => {
    const r = await resolveRequest(dir, req({ url: "https://foo.test/path" }));
    expect(r.project).toBeUndefined();
    expect(r.envName).toBe("adhoc");
    expect(r.env).toEqual({ baseURL: "https://foo.test/path", kind: "production", readOnly: false });
  });
  it("accepts http urls", async () => {
    expect((await resolveRequest(dir, req({ url: "http://localhost:3000" }))).env.baseURL).toBe("http://localhost:3000");
  });
  it.each(["file:///etc/passwd", "javascript:alert(1)", "ftp://x.test", "chrome://settings", "not a url", "data:text/html,x"])(
    "rejects non-http(s) url %j",
    async (url) => {
      const e = await resolveRequest(dir, req({ url })).catch((x) => x);
      expect(e).toBeInstanceOf(RequestError);
      expect(e.message).toMatch(/http\(s\)/);
    },
  );
  it.each(["https://user:pass@foo.test/", "https://user@foo.test/", "http://:pw@foo.test/"])(
    "rejects url with embedded credentials %j",
    async (url) => {
      const e = await resolveRequest(dir, req({ url })).catch((x) => x);
      expect(e).toBeInstanceOf(RequestError);
      expect(e.message).toMatch(/credentials/);
      expect(e.message).not.toContain("foo.test");
    },
  );
  it("rejects urls longer than 2048 characters, accepts exactly 2048", async () => {
    const base = "https://foo.test/";
    const ok = base + "a".repeat(2048 - base.length);
    expect((await resolveRequest(dir, req({ url: ok }))).env.baseURL).toBe(ok);
    const e = await resolveRequest(dir, req({ url: ok + "a" })).catch((x) => x);
    expect(e).toBeInstanceOf(RequestError);
    expect(e.message).toMatch(/too long/);
  });
  it("neither project nor url -> 400-class error", async () => {
    const e = await resolveRequest(dir, req({})).catch((x) => x);
    expect(e).toBeInstanceOf(RequestError);
    expect(e.message).toBe("project or url is required");
  });
});
