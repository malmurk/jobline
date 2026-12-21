import type { NextConfig } from "next";

/** The Content-Security-Policy is not here: it needs a new nonce for every page and comes from src/proxy.ts. */
const headers = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  // The approval token is in the address, so the address never goes to another site.
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
];

const config: NextConfig = {
  poweredByHeader: false,
  output: process.env.STANDALONE === "1" ? "standalone" : undefined,
  outputFileTracingIncludes: { "/**": ["./drizzle/**/*", "./assets/fonts/**/*", "./samples/*", "./node_modules/@electric-sql/pglite/dist/**/*"] },
  serverExternalPackages: ["@electric-sql/pglite", "pdfkit", "pg", "read-excel-file", "write-excel-file"],
  headers: async () => [
    { source: "/:path*", headers },
    { source: "/q/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
  ],
};

export default config;
