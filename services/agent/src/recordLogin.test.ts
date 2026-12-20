import { describe, it, expect } from "vitest";
import path from "node:path";
import { authStatePath, storageStateRelPath } from "./recordLogin.js";

describe("authStatePath", () => {
  it("builds projects/.auth/<project>-<env>.json", () => {
    expect(authStatePath("/p", "shop", "staging")).toBe(path.join("/p", ".auth", "shop-staging.json"));
  });
  it("rejects names failing the project-name regex", () => {
    expect(() => authStatePath("/p", "../x", "staging")).toThrow();
    expect(() => authStatePath("/p", "shop", "a/b")).toThrow();
    expect(() => authStatePath("/p", "", "staging")).toThrow();
  });
});

describe("storageStateRelPath", () => {
  it("prints the projects-relative path with forward slashes", () => {
    const abs = authStatePath("/p", "my-store", "prod");
    expect(storageStateRelPath("/p", abs)).toBe(".auth/my-store-prod.json");
  });
});
