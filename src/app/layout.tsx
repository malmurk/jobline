import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { connection } from "next/server";
import type { ReactNode } from "react";
import "@/styles/base.css";
import "@/styles/board.css";
import "@/styles/pages.css";

/** Drawn from the lettering on road signs. The overrides put capitals in the middle of a line, so a sign needs no nudging. */
const overpass = localFont({
  src: "./fonts/overpass.woff2", weight: "100 900", display: "swap", variable: "--overpass",
  declarations: [{ prop: "ascent-override", value: "98%" }, { prop: "descent-override", value: "28%" }, { prop: "line-gap-override", value: "0%" }],
});

export const metadata: Metadata = { title: { default: "Jobline", template: "%s, Jobline" }, description: "From enquiry to paid, without the shared spreadsheet." };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#00603F" };

export default async function Root({ children }: { children: ReactNode }) {
  // Every page is made per request: the script nonce of a stored page would be out of date.
  await connection();
  return (
    <html lang="en" className={overpass.variable}>
      <body>
        {/* Here and not in a page, so that no screen can miss it. */}
        {process.env.DEMO_MODE === "1" && <p className="demo-line">Demo with made-up data</p>}
        {children}
      </body>
    </html>
  );
}
