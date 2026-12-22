// Who is asking, read from the headers of a request. Small on purpose: src/proxy.ts loads it for every page.
import { isIPv4, isIPv6 } from "node:net";
import type { Config } from "./config";

export const visitorCookie = (config: Pick<Config, "secureCookies">) => (config.secureCookies ? "__Host-jobline_visitor" : "jobline_visitor");

/** An id that could name a copy of the demo. Whether that copy exists is another question. */
export const visitorIdFrom = (cookie: string | undefined): string | null => (cookie && /^[\w-]{1,64}$/.test(cookie) ? cookie : null);

/** What one connection counts as. IPv6 gives everybody at least a /64, so its first half is the visitor and the rest is not looked at. */
export function networkOf(address: string): string | null {
  if (address.length > 100) return null;
  // Some proxies add the port: 192.0.2.1:5000 and [2001:db8::1]:5000.
  const bare = address.trim().replace(/^\[(.*)\](:\d+)?$/, "$1").replace(/^([\d.]+):\d+$/, "$1").replace(/%.*$/, "");
  if (isIPv4(bare)) return bare;
  if (!isIPv6(bare)) return null;
  const [head = "", tail] = new URL(`http://[${bare}]/`).hostname.slice(1, -1).split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const groups = tail === undefined ? front : [...front, ...Array<string>(8 - front.length - back.length).fill("0"), ...back];
  if (groups.slice(0, 5).every((g) => g === "0") && groups[5] === "ffff") {
    const [a, b] = [Number.parseInt(groups[6]!, 16), Number.parseInt(groups[7]!, 16)];
    return [a >> 8, a & 255, b >> 8, b & 255].join(".");
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/**
 * The network the proxy saw. Null without a trusted proxy: the header is then whatever the sender typed.
 * Behind one, a request without a usable address shares its limits with all others like it.
 */
export function networkFrom(headers: Headers, config: Pick<Config, "trustProxy">): string | null {
  if (!config.trustProxy) return null;
  return networkOf(headers.get("x-forwarded-for")?.split(",").at(-1) ?? "") ?? "unknown";
}
