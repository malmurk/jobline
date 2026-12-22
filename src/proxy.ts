import { NextResponse, type NextRequest } from "next/server";
import { contentSecurityPolicy } from "./server/csp";
import type { Server } from "./server/http";
import { networkFrom, visitorCookie, visitorIdFrom } from "./server/visitor";

/** A new nonce for every page. Next.js reads it from the request header and puts it on its own scripts. */
export async function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const secure = process.env.APP_ORIGIN?.startsWith("https://") ?? false;
  const policy = contentSecurityPolicy(nonce, { secure, development: process.env.NODE_ENV === "development" });
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", policy);
  const response = await closedPage(request) ?? NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  if (secure) response.headers.set("strict-transport-security", "max-age=31536000");
  return response;
}

/**
 * The front door of a full demo. A page cannot choose its own status, so the answer is given here: 503, with the time
 * to wait, for people and for the host's own checks. Whoever has a copy never sees it.
 */
async function closedPage(request: NextRequest): Promise<NextResponse | null> {
  if (request.nextUrl.pathname !== "/" && request.nextUrl.pathname !== "/sign-in") return null;
  // Opened at the start, by src/instrumentation.ts.
  const server = await (globalThis as { joblineServer?: Promise<Server> }).joblineServer?.catch(() => undefined);
  if (!server?.demo) return null;
  const { config } = server;
  const closed = await server.demo.closedFor(visitorIdFrom(request.cookies.get(visitorCookie(config))?.value), networkFrom(request.headers, config));
  if (!closed) return null;
  return new NextResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Jobline demo</title></head><body><h1>The demo is busy</h1><p>${closed.message}</p><p><a href="/sign-in">Try again</a></p></body></html>`,
    { status: closed.status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "retry-after": String(closed.retryAfter ?? 60) } },
  );
}

/** API answers set their own headers, and uploads must not be copied on their way. */
export const config = { matcher: ["/((?!api/|_next/static/|favicon.ico).*)"] };
