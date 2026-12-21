import { randomUUID } from "node:crypto";
import { asc, eq, sql } from "drizzle-orm";
import pg from "pg";
import { expect } from "vitest";
import type { Role } from "@/domain/roles";
import { call, type ActionInput, type ActionName, type ActionResult, type Caller } from "@/server/actions";
import type { Actor } from "@/server/actions/define";
import type { Config } from "@/server/config";
import { openPglite, openPostgres, type Connection } from "@/server/db/client";
import { counters, invoices, jobs, payments, settings, users } from "@/server/db/schema";
import { handleApi, type Server } from "@/server/http";
import { insertMany } from "@/server/jobs/bulk";

export const ORIGIN = "http://localhost:4310";
export const NOW = new Date("2026-06-15T10:00:00Z");
export const TODAY = "2026-06-15";

export type Who = "owner" | "office" | "office2" | "crew" | "crew2";
const ids: Record<Who, string> = {
  owner: "00000000-0000-4000-8000-000000000001", office: "00000000-0000-4000-8000-000000000002",
  office2: "00000000-0000-4000-8000-000000000003", crew: "00000000-0000-4000-8000-000000000004",
  crew2: "00000000-0000-4000-8000-000000000005",
};
const roleOf = (who: Who): Role => who.replace("2", "") as Role;

export class App {
  now = NOW;
  readonly config: Config = {
    databaseUrl: null, dataFolder: "", secret: "test-secret-test-secret-test-secret", demo: false, demoResetHours: 6,
    origin: ORIGIN, secureCookies: false, trustProxy: false,
  };
  readonly ids = ids;
  constructor(private readonly connection: Connection) {}
  get db() {
    return this.connection.db;
  }
  get server(): Server {
    return { db: this.db, config: this.config, clock: () => this.now };
  }
  close = () => this.connection.close();

  async prepare(): Promise<this> {
    await this.db.insert(settings).values({ companyName: "Test Signs", companyAddress: "1 Test Street", timeZone: "Europe/Dublin" });
    await insertMany(this.db, users, (Object.keys(ids) as Who[]).map((who, i) => ({ id: ids[who], name: who, email: `${who}@test.example`, role: roleOf(who), createdAt: new Date(Date.UTC(2020, 0, 1 + i)) })));
    return this;
  }
  caller(who: Who | null): Caller {
    const actor: Actor | null = who && { id: ids[who], name: who, role: roleOf(who), visitorId: null };
    return { db: this.db, config: this.config, actor, now: this.now };
  }
  do<N extends ActionName>(who: Who | null, name: N, input: ActionInput<N>): Promise<ActionResult<N>> {
    return call(this.caller(who), name, input);
  }
  fetch(path: string, init: RequestInit & { cookie?: string } = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    if (init.cookie) headers.set("cookie", init.cookie);
    if (init.method && init.method !== "GET" && !headers.has("origin")) headers.set("origin", ORIGIN);
    return handleApi(this.server, new Request(`${ORIGIN}${path}`, { ...init, headers }));
  }
  post(path: string, body: unknown, cookie?: string, headers: Record<string, string> = {}): Promise<Response> {
    return this.fetch(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", ...headers }, ...(cookie ? { cookie } : {}) });
  }
  /** Sends a file the way a browser form does. */
  async upload(path: string, cookie: string, name: string, bytes: Uint8Array | string, fields: Record<string, string> = {}): Promise<Response> {
    const form = new FormData();
    form.set("file", new File([typeof bytes === "string" ? bytes : new Uint8Array(bytes)], name));
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    // Packed first: Node's own form stream fails when the reader stops half way, as the size limit does.
    const packed = new Response(form);
    return this.fetch(path, { method: "POST", body: await packed.arrayBuffer(), cookie, headers: { "content-type": packed.headers.get("content-type")! } });
  }
  /** Runs an action over HTTP. */
  action(name: string, input: unknown, cookie?: string): Promise<Response> {
    return this.post(`/api/actions/${name}`, input, cookie);
  }
  /** A real session cookie, made through the demo switcher. Crew is the person called "crew". */
  async cookie(role: Role): Promise<string> {
    const demo = this.config.demo;
    this.config.demo = true;
    const response = await this.post("/api/session/view-as", { role });
    this.config.demo = demo;
    return response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  }

  async job(options: { assign?: Who[]; title?: string } = {}): Promise<string> {
    const { jobId } = await this.do("office", "jobs.create", {
      customer: { name: `Customer ${randomUUID().slice(0, 8)}` }, title: options.title ?? "Shop sign", dueOn: "2026-06-30",
      assigneeIds: (options.assign ?? []).map((w) => ids[w]),
    });
    return jobId;
  }
  /** A job with an approved quote. */
  async approvedJob(options: { assign?: Who[]; title?: string; prices?: number[]; depositBp?: number; taxBp?: number; quantityMilli?: number } = {}) {
    const jobId = await this.job(options);
    const { quoteId } = await this.do("office", "quotes.create", { jobId });
    await this.do("office", "quotes.save", {
      quoteId, lockVersion: 1,
      draft: {
        items: (options.prices ?? [100_00]).map((unitPriceCents, i) => ({ description: `Item ${i + 1}`, quantityMilli: options.quantityMilli ?? 1000, unitPriceCents, taxBp: options.taxBp ?? 2000 })),
        discountKind: "none", discountValue: 0, depositBp: options.depositBp ?? 5000, validUntil: "2026-07-15",
      },
    });
    await this.do("office", "quotes.send", { quoteId });
    await this.do("office", "quotes.recordDecision", { quoteId, approve: true, by: "Customer" });
    return { jobId, quoteId };
  }
  pay(jobId: string, amountCents: number, acceptAhead = false) {
    return this.do("office", "payments.record", { jobId, amountCents, method: "bank", paidOn: TODAY, requestId: randomUUID(), acceptAhead });
  }
  refund(jobId: string, amountCents: number) {
    return this.do("office", "payments.refund", { jobId, amountCents, method: "bank", paidOn: TODAY, requestId: randomUUID() });
  }

  /** The totals kept on each job must equal its documents, and every number series must run 1, 2, 3 without a gap. */
  async checkBooks(): Promise<void> {
    const rows = await this.db.select({
      id: jobs.id, invoiced: jobs.invoicedCents, paid: jobs.paidCents,
      realInvoiced: sql`(select coalesce(sum(case when kind = 'credit_note' then -total_cents else total_cents end), 0) from invoices where job_id = "jobs"."id")`.mapWith(Number),
      realPaid: sql`(select coalesce(sum(case when kind = 'refund' then -amount_cents else amount_cents end), 0) from payments where job_id = "jobs"."id")`.mapWith(Number),
    }).from(jobs);
    for (const r of rows) expect({ id: r.id, invoiced: r.invoiced, paid: r.paid }).toEqual({ id: r.id, invoiced: r.realInvoiced, paid: r.realPaid });

    const numbered = await this.db.select({ series: invoices.series, sequence: invoices.sequence }).from(invoices).orderBy(asc(invoices.series), asc(invoices.sequence));
    const bySeries = Map.groupBy(numbered, (n) => n.series);
    for (const [series, list] of bySeries) {
      expect(list.map((n) => n.sequence)).toEqual(list.map((_, i) => i + 1));
      const [counter] = await this.db.select().from(counters).where(eq(counters.series, series));
      expect(counter!.last).toBe(list.length);
    }
  }
  paymentsOf = (jobId: string) => this.db.select().from(payments).where(eq(payments.jobId, jobId));
  invoicesOf = (jobId: string) => this.db.select().from(invoices).where(eq(invoices.jobId, jobId)).orderBy(asc(invoices.createdAt), asc(invoices.number));
}

export const pgliteApp = async () => new App(await openPglite()).prepare();

/** A fresh database on the real server, with enough connections for calls to run at the same time. */
export async function postgresApp(url: string): Promise<App> {
  const name = `t_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client(url);
  await admin.connect();
  await admin.query(`create database ${name}`);
  await admin.end();
  const target = new URL(url);
  target.pathname = `/${name}`;
  return new App(await openPostgres(target.href, 24)).prepare();
}

/** Status and error code of an answer, "200 ok" when it worked. */
export const answer = async (response: Response | Promise<Response>): Promise<string> => {
  const r = await response;
  const body = r.headers.get("content-type")?.includes("json") ? ((await r.json()) as { error?: { code: string } } | null) : null;
  return `${r.status} ${body?.error?.code ?? "ok"}`;
};

export const codeOf = (promise: Promise<unknown>): Promise<string> =>
  promise.then(() => "ok", (error: { code?: string; message: string }) => error.code ?? error.message);
