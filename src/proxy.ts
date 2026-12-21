import { NextResponse, type NextRequest } from "next/server";
import { contentSecurityPolicy } from "./server/csp";

/** A new nonce for every page. Next.js reads it from the request header and puts it on its own scripts. */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("base64");
  const secure = process.env.APP_ORIGIN?.startsWith("https://") ?? false;
  const policy = contentSecurityPolicy(nonce, { secure, development: process.env.NODE_ENV === "development" });
  const headers = new Headers(request.headers);
  headers.set("x-nonce", nonce);
  headers.set("content-security-policy", policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("content-security-policy", policy);
  if (secure) response.headers.set("strict-transport-security", "max-age=31536000");
  return response;
}

/** API answers set their own headers, and uploads must not be copied on their way. */
export const config = { matcher: ["/((?!api/|_next/static/|favicon.ico).*)"] };
