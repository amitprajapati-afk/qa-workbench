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
