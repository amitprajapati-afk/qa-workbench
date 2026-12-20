import { describe, expect, it } from "vitest";
import { isAllowedEmail } from "./allowedEmail";

const D = "devxlabs.ai";
describe("isAllowedEmail", () => {
  it("accepts user@devxlabs.ai, case-insensitively", () => {
    expect(isAllowedEmail("user@devxlabs.ai", D)).toBe(true);
    expect(isAllowedEmail("User@DevXLabs.AI", D)).toBe(true);
    expect(isAllowedEmail("user@devxlabs.ai", "DevXLabs.ai")).toBe(true);
    expect(isAllowedEmail(" user@devxlabs.ai ", D)).toBe(true);
  });
  it("rejects other domains", () => {
    expect(isAllowedEmail("user@gmail.com", D)).toBe(false);
  });
  it("rejects lookalikes and subdomains", () => {
    expect(isAllowedEmail("x@evil.com.devxlabs.ai.evil.com", D)).toBe(false);
    expect(isAllowedEmail("x@devxlabs.ai.evil.com", D)).toBe(false);
    expect(isAllowedEmail("x@sub.devxlabs.ai", D)).toBe(false);
    expect(isAllowedEmail("x@evildevxlabs.ai", D)).toBe(false);
    expect(isAllowedEmail("x@devxlabs.ai.", D)).toBe(false);
  });
  it("rejects null, undefined, empty, no-@ and multiple-@", () => {
    expect(isAllowedEmail(null, D)).toBe(false);
    expect(isAllowedEmail(undefined, D)).toBe(false);
    expect(isAllowedEmail("", D)).toBe(false);
    expect(isAllowedEmail("devxlabs.ai", D)).toBe(false);
    expect(isAllowedEmail("@devxlabs.ai", D)).toBe(false);
    expect(isAllowedEmail("a@evil.com@devxlabs.ai", D)).toBe(false);
    expect(isAllowedEmail("a@b@devxlabs.ai", D)).toBe(false);
  });
  it("never allows everyone when the domain is empty or unset", () => {
    expect(isAllowedEmail("user@devxlabs.ai", "")).toBe(false);
    expect(isAllowedEmail("user@devxlabs.ai", "  ")).toBe(false);
    expect(isAllowedEmail("user@devxlabs.ai", undefined as unknown as string)).toBe(false);
    expect(isAllowedEmail("user@", "")).toBe(false);
  });
});
