import { describe, expect, it } from "vitest";
import { isAllowedEmail, isAllowedSignIn } from "./allowedEmail";

const D = "example.com";
describe("isAllowedEmail", () => {
  it("accepts user@example.com, case-insensitively", () => {
    expect(isAllowedEmail("user@example.com", D)).toBe(true);
    expect(isAllowedEmail("User@Example.COM", D)).toBe(true);
    expect(isAllowedEmail("user@example.com", "Example.com")).toBe(true);
    expect(isAllowedEmail(" user@example.com ", D)).toBe(true);
  });
  it("rejects other domains", () => {
    expect(isAllowedEmail("user@gmail.com", D)).toBe(false);
  });
  it("rejects lookalikes and subdomains", () => {
    expect(isAllowedEmail("x@evil.com.example.com.evil.com", D)).toBe(false);
    expect(isAllowedEmail("x@example.com.evil.com", D)).toBe(false);
    expect(isAllowedEmail("x@sub.example.com", D)).toBe(false);
    expect(isAllowedEmail("x@evilexample.com", D)).toBe(false);
    expect(isAllowedEmail("x@example.com.", D)).toBe(false);
  });
  it("rejects null, undefined, empty, no-@ and multiple-@", () => {
    expect(isAllowedEmail(null, D)).toBe(false);
    expect(isAllowedEmail(undefined, D)).toBe(false);
    expect(isAllowedEmail("", D)).toBe(false);
    expect(isAllowedEmail("example.com", D)).toBe(false);
    expect(isAllowedEmail("@example.com", D)).toBe(false);
    expect(isAllowedEmail("a@evil.com@example.com", D)).toBe(false);
    expect(isAllowedEmail("a@b@example.com", D)).toBe(false);
  });
  it("never allows everyone when the domain is empty or unset", () => {
    expect(isAllowedEmail("user@example.com", "")).toBe(false);
    expect(isAllowedEmail("user@example.com", "  ")).toBe(false);
    expect(isAllowedEmail("user@example.com", undefined as unknown as string)).toBe(false);
    expect(isAllowedEmail("user@", "")).toBe(false);
  });
});

describe("isAllowedSignIn", () => {
  const user = { email: "user@example.com" };
  const good = { email_verified: true, hd: "example.com" };
  it("accepts a verified, in-domain Workspace account", () => {
    expect(isAllowedSignIn(user, good, D)).toBe(true);
    expect(isAllowedSignIn(user, { ...good, hd: "Example.COM" }, D)).toBe(true);
  });
  it("requires email_verified === true (missing, false, 'true' all fail)", () => {
    expect(isAllowedSignIn(user, { hd: "example.com" }, D)).toBe(false);
    expect(isAllowedSignIn(user, { ...good, email_verified: false }, D)).toBe(false);
    expect(isAllowedSignIn(user, { ...good, email_verified: "true" }, D)).toBe(false);
    expect(isAllowedSignIn(user, undefined, D)).toBe(false);
  });
  it("requires the hosted-domain claim to equal the allowed domain", () => {
    expect(isAllowedSignIn(user, { email_verified: true }, D)).toBe(false);
    expect(isAllowedSignIn(user, { ...good, hd: "other.com" }, D)).toBe(false);
    expect(isAllowedSignIn(user, { ...good, hd: 5 }, D)).toBe(false);
  });
  it("still applies the email domain check and never allows an unset domain", () => {
    expect(isAllowedSignIn({ email: "user@gmail.com" }, good, D)).toBe(false);
    expect(isAllowedSignIn(user, good, "")).toBe(false);
    expect(isAllowedSignIn(undefined, good, D)).toBe(false);
  });
});
