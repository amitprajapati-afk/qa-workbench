import NextAuth from "next-auth";
import { authEnabled, authOptions } from "@/lib/auth";

const handler = NextAuth(authOptions);

// Off by default: with AUTH_ENABLED unset there is no sign-in surface at all.
const guarded = (req: Request, ctx: unknown) =>
  authEnabled()
    ? (handler as (r: Request, c: unknown) => Promise<Response>)(req, ctx)
    : Promise.resolve(new Response("not found", { status: 404 }));

export { guarded as GET, guarded as POST };
