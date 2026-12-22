// Writes docs/API.md from the code, so the document cannot disagree with it. npm run docs:api
import { mkdirSync, writeFileSync } from "node:fs";
import { z } from "zod";
import { actions } from "@/server/actions";
import type { PublicAction, StaffAction } from "@/server/actions/define";
import { routes } from "@/server/http";

interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  enum?: unknown[];
  const?: unknown;
  anyOf?: Schema[];
  allOf?: Schema[];
  format?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  additionalProperties?: Schema | boolean;
}

/** A short, readable form of a JSON schema. */
function show(s: Schema): string {
  if (s.anyOf) return [...new Set(s.anyOf.map(show))].join(" or ");
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(" or ");
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.type === "array") return `list of ${show(s.items ?? {})}`;
  if (s.type === "object") {
    if (!s.properties) return "object";
    return `{ ${Object.entries(s.properties).map(([k, v]) => `${k}${s.required?.includes(k) ? "" : "?"}: ${show(v)}`).join(", ")} }`;
  }
  if (s.format === "uuid") return "id";
  if (s.type === "integer") {
    const max = s.maximum !== undefined && s.maximum < Number.MAX_SAFE_INTEGER ? s.maximum : undefined;
    return `whole number${s.minimum !== undefined && s.minimum > -Number.MAX_SAFE_INTEGER ? ` from ${s.minimum}` : ""}${max !== undefined ? ` to ${max}` : ""}`;
  }
  if (s.type === "string") return `text${s.maxLength ? ` up to ${s.maxLength}` : ""}`;
  return String(s.type ?? "any");
}

const cell = (value: string) => value.replaceAll("|", "\\|");
const lines = [
  "# API", "",
  "Written by `npm run docs:api` from `src/server/actions` and `src/server/http.ts`.", "",
  "All amounts are whole cents, all rates are basis points (2000 is 20%), quantities are thousandths, dates are `YYYY-MM-DD`.", "",
  "Requests that change something must send an `Origin` header equal to the address of the application. Errors look like",
  "`{ \"error\": { \"code\", \"message\", \"details\"? } }`. Any call can answer `401 sign_in`, `403 not_allowed`, `403 other_site`, `404 not_found`, `422 invalid_input`,",
  "`429 busy` (too much heavy work at once) and `500 server_error`. In demo mode also `403 no_copy`, `429 demo_limit`, `429 demo_busy` and `503 demo_full`.",
  "A `Retry-After` header says when it is worth trying again.", "",
  "## Routes", "", "| Method | Path | Who | What |", "|---|---|---|---|",
  ...routes.map((r) => `| ${r.method} | \`${r.label}\` | ${cell(r.access)} | ${cell(r.summary)} |`), "",
  "## Actions", "", "Call one with `POST /api/actions/{name}` and a JSON body.", "",
];
for (const [name, value] of Object.entries(actions)) {
  const action = value as unknown as StaffAction | PublicAction;
  const schema = z.toJSONSchema(action.input, { io: "input", unrepresentable: "any" }) as Schema;
  const fields = Object.entries(schema.properties ?? {});
  lines.push(`### ${name}`, "", `${action.summary}.`, "", `Who: ${action.roles === "public" ? "anyone with a valid token" : action.roles.join(", ")}. ${action.writes ? "Changes data." : "Reads only."}`);
  if (action.errors.length) lines.push("", `Errors: ${action.errors.map((e) => `\`${e}\``).join(", ")}.`);
  if (fields.length) lines.push("", "| Field | Needed | Value |", "|---|---|---|", ...fields.map(([k, v]) => `| \`${k}\` | ${schema.required?.includes(k) ? "yes" : "no"} | ${cell(show(v))} |`));
  lines.push("");
}
mkdirSync("docs", { recursive: true });
writeFileSync("docs/API.md", lines.join("\n"));
console.log(`docs/API.md: ${routes.length} routes, ${Object.keys(actions).length} actions`);
