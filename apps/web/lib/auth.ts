import type { NextAuthOptions } from "next-auth";
import GoogleProvider from "next-auth/providers/google";
import { isAllowedSignIn } from "./allowedEmail";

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
      return isAllowedSignIn(user, profile as { email_verified?: unknown; hd?: unknown } | undefined, process.env.ALLOWED_EMAIL_DOMAIN ?? "");
    },
  },
};
