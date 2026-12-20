/**
 * Strict company-domain check for sign-in. Exact (case-insensitive) match of the part after
 * the single "@"; subdomains, suffix/prefix lookalikes and malformed addresses are rejected.
 * An empty/missing domain allows nobody (never "allow all").
 */
export function isAllowedEmail(email: string | null | undefined, domain: string): boolean {
  if (typeof email !== "string" || typeof domain !== "string") return false;
  const allowed = domain.trim().toLowerCase();
  if (!allowed) return false;
  const parts = email.trim().toLowerCase().split("@");
  if (parts.length !== 2) return false;
  const [local, host] = parts;
  return local.length > 0 && host === allowed;
}

/**
 * Full sign-in decision from the Google profile: the email must be verified (`=== true`, so a
 * missing claim fails), at the allowed domain, and, when ALLOWED_EMAIL_DOMAIN is set, the Google
 * Workspace hosted-domain claim (`hd`) must equal it too.
 */
export function isAllowedSignIn(
  user: { email?: string | null } | undefined,
  profile: { email_verified?: unknown; hd?: unknown } | undefined,
  domain: string,
): boolean {
  if (profile?.email_verified !== true) return false;
  if (!isAllowedEmail(user?.email, domain)) return false;
  const allowed = domain.trim().toLowerCase();
  return typeof profile.hd === "string" && profile.hd.trim().toLowerCase() === allowed;
}
