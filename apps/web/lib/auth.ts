import type { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import { isAllowedEmail } from "./allowedEmail";

/** Server-side switch. Everything auth-related is a no-op unless this is exactly "true". */
export const authEnabled = () => process.env.AUTH_ENABLED === "true";

export const authOptions: NextAuthOptions = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    }),
  ],
  session: { strategy: "jwt" },
  secret: process.env.NEXTAUTH_SECRET,
  debug: false, // never log tokens
  callbacks: {
    async signIn({ user, profile }) {
      const verified = (profile as { email_verified?: boolean } | undefined)?.email_verified;
      if (verified === false) return false;
      return isAllowedEmail(user.email, process.env.ALLOWED_EMAIL_DOMAIN ?? "");
    },
  },
};
