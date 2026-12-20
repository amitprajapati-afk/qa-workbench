import { describe, it, expect } from "vitest";
import { buildChromiumArgs } from "./provider.js";

describe("buildChromiumArgs", () => {
  it("avoids macOS keychain prompts and isolates the profile", () => {
    const args = buildChromiumArgs({ port: 1234, profileDir: "/tmp/p", headless: true });
    expect(args).toContain("--use-mock-keychain");
    expect(args).toContain("--password-store=basic");
    expect(args).toContain("--remote-debugging-port=1234");
    expect(args).toContain("--user-data-dir=/tmp/p");
    expect(args).toContain("--headless=new");
  });
});
