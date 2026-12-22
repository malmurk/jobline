import { randomUUID } from "node:crypto";
import { readFile as readFileFromDisk } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ROLES } from "@/domain/roles";
import { countDemoUse, publicContext, runAction, staffContext, type Caller } from "./actions";
import { startImport } from "./actions/imports";
import type { Config } from "./config";
import type { Db } from "./db/client";
import { DEMO, type DemoCopies } from "./demo";
import { exportInput, exportList } from "./documents/exports";
import { addFile, MAX_FILE_BYTES, readFile } from "./documents/files";
import { invoicePdf, jobSheetPdf, publicQuotePdf, quotePdf, type PdfFile } from "./documents/pdf";
import { AppError, isAppError, postgresCode } from "./errors";
import { turns } from "./limits";
import { login, logout, SESSION_DAYS, viewAs, whoIs } from "./session";
import { networkFrom, visitorCookie, visitorIdFrom } from "./visitor";

export interface Server {
  /** In the demo this is the untouched company, for requests from nobody in particular. It can only be read. */
  db: Db;
  demo?: DemoCopies;
  config: Config;
  clock: () => Date;
}

/** PostgreSQL's code for a change in a transaction that may only read. */
const READ_ONLY = "25006";
const MAX_JSON = 2 * 1024 * 1024;
const MAX_FORM = MAX_FILE_BYTES + 64 * 1024;

const cookieName = (config: Config) => (config.secureCookies ? "__Host-jobline" : "jobline");
/** Set after a sign-in. See login in session.ts. */
const DEVICE_COOKIE = "jobline_device";
const DEVICE_DAYS = 365;

const setCookie = (config: Config, name: string, value: string, seconds: number) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${seconds}${config.secureCookies ? "; Secure" : ""}`;

export function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

export async function callerFrom(server: Server, headers: Headers): Promise<Caller> {
  const cookies = headers.get("cookie");
  const now = server.clock();
  const visitorId = visitorIdFrom(readCookie(cookies, visitorCookie(server.config)));
  // Everything a request does goes through this one database, so a visitor has no way into another copy,
  // and whoever has none of his own gets the original, which cannot be written to.
  const own = server.demo?.find(visitorId) ?? null;
  const db = own ?? server.db;
  const actor = await whoIs(db, readCookie(cookies, cookieName(server.config)), now);
  const network = networkFrom(headers, server.config);
  // An invented visitor cookie names nobody.
  const person = own ? `visitor ${visitorId}` : actor ? `user ${actor.id}` : network ?? "nobody";
  return {
    db, config: server.config, actor, now, visitorId, who: { person, network: network ?? person },
    ...(server.demo ? { checkRoom: () => server.demo!.checkRoom(visitorId) } : {}),
  };
}

/** A browser always sends Origin on a POST. Anything that is not our own page is refused, with or without cookies. */
function refuseOtherSites(request: Request, config: Config) {
  const own = config.origin ?? `${new URL(request.url).protocol}//${request.headers.get("host") ?? new URL(request.url).host}`;
  const site = request.headers.get("sec-fetch-site");
  if (request.headers.get("origin") !== own || (site !== null && site !== "same-origin")) {
    throw new AppError(403, "other_site", "This request did not come from the application.");
  }
}

async function readBody(request: Request, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const tooLarge = new AppError(413, "too_large", "This is too large to send.");
  if (Number(request.headers.get("content-length") ?? 0) > max) throw tooLarge;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.length;
    if (size > max) throw tooLarge;
    chunks.push(chunk);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

async function readJson<S extends z.ZodType>(request: Request, schema: S): Promise<z.output<S>> {
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) {
    throw new AppError(415, "not_json", "Send JSON.");
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(await readBody(request, MAX_JSON)) || "{}");
  } catch (error) {
    throw isAppError(error) ? error : new AppError(400, "not_json", "This is not valid JSON.");
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppError(422, "invalid_input", "Some fields are not right.");
  return parsed.data;
}

async function readUpload(request: Request) {
  const type = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data\b/i.test(type)) throw new AppError(415, "not_a_form", "Send the file as a form.");
  const body = await readBody(request, MAX_FORM);
  const form = await new Response(body, { headers: { "content-type": type } }).formData().catch(() => {
    throw new AppError(400, "not_a_form", "This upload could not be read.");
  });
  const file = form.get("file");
  if (!(file instanceof File)) throw new AppError(422, "invalid_input", "Choose a file.");
  return { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()), officeOnly: form.get("officeOnly") === "true" };
}

const json = (value: unknown, status = 200, cookies: string[] = []) => {
  const response = Response.json(value, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  for (const cookie of cookies) response.headers.append("set-cookie", cookie);
  return response;
};

/** Files are always offered as a download and can never run as a page of this site. */
const download = (name: string, mime: string, bytes: Uint8Array) =>
  new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": mime, "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox",
    },
  });
const pdf = ({ name, bytes }: PdfFile) => download(name, "application/pdf", bytes);

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const id = z.uuid({ error: "Not an id" });
const needId = (value: string | undefined) => {
  const parsed = id.safeParse(value);
  if (!parsed.success) throw new AppError(404, "not_found", "Not found.");
  return parsed.data;
};

interface Route {
  method: "GET" | "POST" | "DELETE";
  path: RegExp;
  /** For the API document. */
  label: string;
  access: string;
  summary: string;
  /** Makes a file from many rows. These wait for their turn, see limits.ts. */
  heavy?: true;
  run(server: Server, request: Request, caller: Caller, part: string | undefined): Promise<Response>;
}

export const routes: Route[] = [
  {
    method: "GET", path: /^\/api\/health$/, label: "/api/health", access: "public", summary: "Answers when the server and the database are up",
    run: async (_s, _r, caller) => json({ ok: true, today: (await publicContext(caller)).today }),
  },
  {
    method: "POST", path: /^\/api\/actions\/([\w.]+)$/, label: "/api/actions/{name}", access: "see the list of actions", summary: "Runs one action with a JSON body",
    run: async (_s, request, caller, name) => json(await runAction(name!, await readJson(request, z.unknown()), caller)),
  },
  {
    method: "POST", path: /^\/api\/session$/, label: "/api/session", access: "public", summary: "Sign in with { email, password }. Sets the session cookie",
    async run(server, request, caller) {
      const input = await readJson(request, z.object({ email: z.string().max(200), password: z.string().max(200) }));
      await server.demo?.checkCopy(caller.visitorId ?? null, DEMO.copyBytes + DEMO.sessionBytes);
      const device = readCookie(request.headers.get("cookie"), DEVICE_COOKIE);
      const signedIn = await login(caller.db, server.config.secret, { ...input, device, ip: networkFrom(request.headers, server.config) }, caller.now);
      return json({ ok: true }, 200, [
        setCookie(server.config, cookieName(server.config), signedIn.token, SESSION_DAYS * 86_400),
        setCookie(server.config, DEVICE_COOKIE, signedIn.device, DEVICE_DAYS * 86_400),
      ]);
    },
  },
  {
    method: "DELETE", path: /^\/api\/session$/, label: "/api/session", access: "signed in", summary: "Sign out",
    async run(server, request, caller) {
      const token = readCookie(request.headers.get("cookie"), cookieName(server.config));
      // Without an actor there is no such session, and in the demo perhaps no copy any more.
      if (token && caller.actor) await logout(caller.db, token);
      return json({ ok: true }, 200, [setCookie(server.config, cookieName(server.config), "", 0)]);
    },
  },
  {
    method: "POST", path: /^\/api\/session\/view-as$/, label: "/api/session/view-as", access: "public, demo mode only", summary: "Demo switcher: { role } gives a session as that role without a password",
    async run(server, request, caller) {
      const { role } = await readJson(request, z.object({ role: z.enum(ROLES) }));
      // Only an id that already has a copy is kept. Any other becomes a new random one, so nobody can choose it.
      const own = server.demo ? server.demo.find(caller.visitorId ?? null) : caller.db;
      const visitor = own && caller.visitorId ? caller.visitorId : randomUUID();
      if (own) await server.demo?.checkCopy(visitor, DEMO.copyBytes + DEMO.sessionBytes);
      const db = own ?? await server.demo!.make(visitor, networkFrom(request.headers, server.config));
      const token = await viewAs(db, server.config, role, visitor, caller.now);
      return json({ role }, 200, [
        setCookie(server.config, cookieName(server.config), token, SESSION_DAYS * 86_400),
        setCookie(server.config, visitorCookie(server.config), visitor, SESSION_DAYS * 86_400),
      ]);
    },
  },
  {
    method: "POST", path: /^\/api\/jobs\/([^/]+)\/files$/, label: "/api/jobs/{jobId}/files", access: "owner, office, crew on own jobs", summary: "Add a file: form fields file and officeOnly. PDF, PNG, JPEG or WebP, up to 5 MB",
    async run(_s, request, caller, jobId) {
      const context = await staffContext(caller);
      const upload = await readUpload(request);
      await countDemoUse(caller, upload.bytes.length);
      return json(await addFile(context, { ...upload, jobId: needId(jobId) }));
    },
  },
  {
    method: "GET", path: /^\/api\/files\/([^/]+)$/, label: "/api/files/{fileId}", access: "owner, office, crew on own jobs", summary: "Download a file. Crew cannot get office-only files",
    async run(_s, _r, caller, fileId) {
      const file = await readFile(await staffContext(caller), needId(fileId));
      return download(file.name, file.mime, file.data);
    },
  },
  {
    method: "POST", path: /^\/api\/imports$/, label: "/api/imports", access: "owner, office", summary: "Upload a spreadsheet: form field file, XLSX or CSV, up to 5 MB and 5,000 rows. Answers with the columns and a guessed mapping",
    async run(_s, request, caller) {
      const context = await staffContext(caller);
      if (context.actor.role === "crew") throw new AppError(403, "not_allowed", "You do not have access to this.");
      const upload = await readUpload(request);
      await countDemoUse(caller, upload.bytes.length);
      const started = await startImport(context, upload.name, upload.bytes, (stored) => countDemoUse(caller, stored), caller.who);
      return json(started);
    },
  },
  {
    method: "GET", path: /^\/api\/quotes\/([^/]+)\/pdf$/, label: "/api/quotes/{quoteId}/pdf", access: "owner, office", summary: "Quote as PDF", heavy: true,
    run: async (_s, _r, caller, quoteId) => pdf(await quotePdf(await staffContext(caller), needId(quoteId))),
  },
  {
    method: "GET", path: /^\/api\/invoices\/([^/]+)\/pdf$/, label: "/api/invoices/{invoiceId}/pdf", access: "owner, office", summary: "Invoice or credit note as PDF", heavy: true,
    run: async (_s, _r, caller, invoiceId) => pdf(await invoicePdf(await staffContext(caller), needId(invoiceId))),
  },
  {
    method: "GET", path: /^\/api\/jobs\/([^/]+)\/pdf$/, label: "/api/jobs/{jobId}/pdf", access: "owner, office, crew on own jobs", summary: "Job sheet for the workshop as PDF, without prices", heavy: true,
    run: async (_s, _r, caller, jobId) => pdf(await jobSheetPdf(await staffContext(caller), needId(jobId))),
  },
  {
    method: "GET", path: /^\/api\/public\/quote-pdf$/, label: "/api/public/quote-pdf?token=", access: "public with a valid approval token", summary: "The customer's copy of the quote as PDF", heavy: true,
    run: async (_s, request, caller) => pdf(await publicQuotePdf(await publicContext(caller), new URL(request.url).searchParams.get("token") ?? "")),
  },
  {
    method: "GET", path: /^\/api\/sample$/, label: "/api/sample?type=", access: "public, demo mode only", summary: "The messy spreadsheet that ships with the demo: type=xlsx or type=csv",
    async run(server, request) {
      const type = new URL(request.url).searchParams.get("type") === "csv" ? "csv" : "xlsx";
      if (!server.config.demo) throw new AppError(404, "not_found", "Not found.");
      return download(`workshop-jobs.${type}`, type === "csv" ? "text/csv" : XLSX, await readFileFromDisk(path.join(process.cwd(), "samples", `workshop-jobs.${type}`)));
    },
  },
  {
    method: "GET", path: /^\/api\/export$/, label: "/api/export?list=", access: "owner, office; crew only list=jobs, own jobs, no prices",
    summary: "Any list as XLSX: jobs, customers, invoices, payments or money. Jobs also take search, stage, late=true, assigneeId and customerId", heavy: true,
    async run(_s, request, caller) {
      const context = await staffContext(caller);
      const query = Object.fromEntries(new URL(request.url).searchParams);
      const parsed = exportInput.safeParse({ ...query, late: query.late === "true" });
      if (!parsed.success) throw new AppError(422, "invalid_input", "This list cannot be exported.");
      const file = await exportList(context, parsed.data);
      return download(file.name, XLSX, file.bytes);
    },
  },
];

export async function handleApi(server: Server, request: Request): Promise<Response> {
  try {
    const { pathname } = new URL(request.url);
    for (const route of routes) {
      const match = route.method === request.method ? route.path.exec(pathname) : null;
      if (!match) continue;
      if (route.method !== "GET") refuseOtherSites(request, server.config);
      const caller = await callerFrom(server, request.headers);
      const run = () => route.run(server, request, caller, match[1]);
      return await (route.heavy ? turns.heavy.run(caller.who!, run, server.config.demo) : run());
    }
    throw new AppError(404, "not_found", "Not found.");
  } catch (error) {
    if (isAppError(error)) {
      const response = json({ error: { code: error.code, message: error.message, ...(error.details === undefined ? {} : { details: error.details }) } }, error.status);
      if (error.retryAfter) response.headers.set("retry-after", String(error.retryAfter));
      return response;
    }
    // The one place for all of them: any change by somebody without a copy of the demo ends here, see untouched in demo.ts.
    if (postgresCode(error) === READ_ONLY) return json({ error: { code: "no_copy", message: "This can only be changed in the browser that opened the demo. Open the demo first." } }, 403);
    console.error(error);
    return json({ error: { code: "server_error", message: "Something went wrong. Nothing was saved." } }, 500);
  }
}
