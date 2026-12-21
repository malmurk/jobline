import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: { default: "Jobline", template: "%s, Jobline" }, description: "From enquiry to paid, without the shared spreadsheet." };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default async function Root({ children }: { children: ReactNode }) {
  // Every page is made per request: the script nonce of a stored page would be out of date.
  await connection();
  return <html lang="en"><body>{children}</body></html>;
}
