import { NextResponse, type NextRequest } from "next/server";
import { getToken } from "next-auth/jwt";

/** Redirects unauthenticated users to sign-in, only when AUTH_ENABLED=true. Otherwise a no-op. */
export async function middleware(req: NextRequest) {
  if (process.env.AUTH_ENABLED !== "true") return NextResponse.next();
  const token = await getToken({ req, secret: process.env.NEXTAUTH_SECRET });
  if (token?.email) return NextResponse.next();
  const url = new URL("/api/auth/signin", req.url);
  url.searchParams.set("callbackUrl", req.url);
  return NextResponse.redirect(url);
}

// API routes answer 401 themselves; auth endpoints and static assets must stay reachable.
export const config = { matcher: ["/((?!api/|_next/|favicon.ico).*)"] };
