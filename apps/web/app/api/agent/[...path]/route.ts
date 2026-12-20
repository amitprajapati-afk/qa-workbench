import { getServerSession } from "next-auth";
import { authEnabled, authOptions } from "@/lib/auth";
import { isAllowedEmail } from "@/lib/allowedEmail";

// Server-to-server proxy to the agent service. The only place that attaches identity headers.
const AGENT = (process.env.AGENT_HTTP_URL ?? "http://127.0.0.1:4000").replace(/\/$/, "");
const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

async function proxy(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  if (!authEnabled()) return Response.json({ error: "not found" }, { status: 404 });

  const session = await getServerSession(authOptions);
  const email = session?.user?.email;
  const secret = process.env.AGENT_SHARED_SECRET;
  if (!email || !isAllowedEmail(email, process.env.ALLOWED_EMAIL_DOMAIN ?? "")) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!secret) return Response.json({ error: "server misconfigured" }, { status: 500 });

  const { path } = await ctx.params;
  if (!path.every((s) => SAFE_SEGMENT.test(s))) return Response.json({ error: "bad path" }, { status: 400 });

  // Fresh header set: client-supplied x-workbench-* (or anything else) is never forwarded.
  const headers = new Headers({ "x-workbench-user": email, "x-workbench-secret": secret });
  const init: RequestInit = { method: req.method, headers };
  if (req.method === "POST") {
    headers.set("content-type", req.headers.get("content-type") ?? "application/json");
    init.body = await req.text();
  }
  try {
    const upstream = await fetch(`${AGENT}/${path.join("/")}`, init);
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { "content-type": upstream.headers.get("content-type") ?? "application/json" },
    });
  } catch {
    return Response.json({ error: "agent unreachable" }, { status: 502 });
  }
}

export { proxy as GET, proxy as POST };
