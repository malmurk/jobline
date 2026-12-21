// Fills a database with 20,000 jobs, times the main screens and saves the query plans.
// npm run perf                      on PGlite, the database of the local run
// DATABASE_URL=... npm run perf     on a PostgreSQL server. The database must be empty: the seed replaces everything in it.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { sql } from "drizzle-orm";
import { handleApi, type Server } from "@/server/http";
import { openPglite, openPostgres } from "@/server/db/client";
import { settings } from "@/server/db/schema";
import { LARGE_SIZE, seed } from "@/server/seed";

const ROUNDS = 40;
const LIMIT_MS = 200;
const ORIGIN = "http://localhost:4310";
const url = process.env.DATABASE_URL;
const engine = url ? "PostgreSQL server" : "PGlite";

const { db, close } = url ? await openPostgres(url) : await openPglite();
if (url && (await db.select().from(settings)).length) throw new Error("This database is not empty. The seed would replace what is in it.");
const seeding = performance.now();
await seed(db, LARGE_SIZE, new Date());
await db.execute(sql`analyze`);
console.log(`Seeded ${LARGE_SIZE.live + LARGE_SIZE.closed} jobs in ${Math.round(performance.now() - seeding)} ms on ${engine}`);

const server: Server = {
  db, clock: () => new Date(),
  config: { databaseUrl: null, dataFolder: "", secret: "x".repeat(40), demo: true, demoResetHours: 6, origin: ORIGIN, secureCookies: false, trustProxy: false },
};
const post = (path: string, body: unknown, cookie = "") =>
  handleApi(server, new Request(ORIGIN + path, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", cookie }, body: JSON.stringify(body) }));
const signIn = async (role: string) => (await post("/api/session/view-as", { role })).headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const office = await signIn("office");
const crew = await signIn("crew");

const { rows: [some] } = (await db.execute(sql`select j.id, j.customer_id, (select user_id from job_assignees limit 1) as person from jobs j join invoices i on i.job_id = j.id where j.stage = 'installed' limit 1`)) as unknown as { rows: { id: string; customer_id: string; person: string }[] };

const action = (name: string, body: unknown, cookie = office) => () => post(`/api/actions/${name}`, body, cookie);
const get = (path: string, cookie = office) => () => handleApi(server, new Request(ORIGIN + path, { headers: { cookie } }));
// The same reads, at the same time, as src/app/(app)/board/page.tsx.
const wholeBoard = async () => {
  const answers = await Promise.all([action("jobs.board", {})(), action("staff.list", {})(), action("jobs.list", { late: true, limit: 8 })(), action("money.overview", { limit: 1 })()]);
  const failed = answers.find((a) => !a.ok);
  return failed ?? new Response(new Blob(await Promise.all(answers.map((a) => a.blob()))));
};
const screens: { name: string; ask: () => Promise<Response>; rounds?: number; heavy?: boolean }[] = [
  { name: "Board, all four reads of the page", ask: wholeBoard },
  { name: "Board", ask: action("jobs.board", {}) },
  { name: "Board, crew", ask: action("jobs.board", {}, crew) },
  { name: "Board, late only", ask: action("jobs.board", { late: true }) },
  { name: "Board, one person", ask: action("jobs.board", { assigneeId: some!.person }) },
  { name: "Board, search", ask: action("jobs.board", { search: "van brind" }) },
  { name: "Jobs, first page", ask: action("jobs.list", {}) },
  { name: "Jobs, page 300", ask: action("jobs.list", { offset: 14_950 }) },
  { name: "Jobs, closed, page 300", ask: action("jobs.list", { stage: "closed", offset: 14_950 }) },
  { name: "Jobs, search by number", ask: action("jobs.list", { search: "12345" }) },
  { name: "Jobs, search with 2 letters", ask: action("jobs.list", { search: "va" }) },
  { name: "Jobs of one customer", ask: action("jobs.list", { customerId: some!.customer_id }) },
  { name: "Job page", ask: action("jobs.get", { jobId: some!.id }) },
  { name: "Money", ask: action("money.overview", {}) },
  { name: "Customers", ask: action("customers.list", {}) },
  { name: "Customers, search", ask: action("customers.list", { search: "brew" }) },
  { name: "Invoices", ask: action("invoices.list", {}) },
  { name: "Payments", ask: action("payments.list", {}) },
  { name: "Export of all jobs", ask: get("/api/export?list=jobs"), rounds: 3, heavy: true },
  { name: "Export of all invoices", ask: get("/api/export?list=invoices"), rounds: 3, heavy: true },
];

const rows: string[] = [];
let slow = 0;
for (const s of screens) {
  const times: number[] = [];
  let bytes = 0;
  for (let i = 0; i < (s.rounds ?? ROUNDS) + 3; i++) {
    const start = performance.now();
    const response = await s.ask();
    bytes = (await response.arrayBuffer()).byteLength;
    if (!response.ok) throw new Error(`${s.name}: ${response.status}`);
    if (i >= 3 || s.heavy) times.push(performance.now() - start); // the first three warm up
  }
  times.sort((a, b) => a - b);
  const at = (p: number) => times[Math.min(times.length - 1, Math.ceil(times.length * p) - 1)]!;
  const over = !s.heavy && at(0.95) > LIMIT_MS;
  if (over) slow += 1;
  rows.push(`| ${s.name} | ${at(0.5).toFixed(1)} | ${at(0.95).toFixed(1)} | ${Math.round(bytes / 1024)} |${over ? " over the limit |" : s.heavy ? " download, no limit |" : " ok |"}`);
  console.log(rows.at(-1));
}

const today = new Date().toISOString().slice(0, 10);
const plans: [string, ReturnType<typeof sql>][] = [
  ["One board column", sql`select j.*, c.name from jobs j join customers c on c.id = j.customer_id where j.stage = 'ready' order by j.due_on asc nulls last, j.id limit 30`],
  ["Counts per stage", sql`select stage, count(*) from jobs group by stage`],
  ["Late jobs", sql`select j.id from jobs j where j.due_on < ${today} and j.stage in ('enquiry','quoted','approved','in_production','ready') order by j.due_on asc nulls last, j.id limit 50`],
  ["Search", sql`select j.id from jobs j where j.search_text like '%van%' and j.search_text like '%brind%' order by j.due_on asc nulls last, j.id limit 50`],
  ["Jobs of one crew member", sql`select j.id from jobs j where exists (select 1 from job_assignees a where a.job_id = j.id and a.user_id = ${some!.person}) and j.stage = 'ready' order by j.due_on asc nulls last, j.id limit 30`],
  ["Closed jobs, newest first", sql`select j.id from jobs j where j.stage = 'closed' order by j.number desc limit 30`],
  ["Who owes", sql`select j.id, c.name from jobs j join customers c on c.id = j.customer_id where j.invoiced_cents > j.paid_cents order by c.name`],
  ["Invoices, newest first", sql`select id from invoices order by issued_on desc, sequence desc, id desc limit 50`],
  ["Payments, newest first", sql`select id from payments order by paid_on desc, id desc limit 50`],
  ["Invoices of one job", sql`select * from invoices where job_id = ${some!.id}`],
];
const explained: string[] = [];
for (const [name, query] of plans) {
  const { rows: plan } = (await db.execute(sql`explain (analyze, buffers off) ${query}`)) as unknown as { rows: Record<string, string>[] };
  explained.push(`### ${name}`, "", "```", ...plan.map((r) => Object.values(r)[0]!), "```", "");
}
await close();

const file = url ? "docs/PERFORMANCE-postgres.md" : "docs/PERFORMANCE.md";
mkdirSync("docs", { recursive: true });
rmSync(file, { force: true });
writeFileSync(file, [
  `# Times on 20,000 jobs, ${engine}`, "",
  `Written by \`npm run perf\` on ${today}. ${os.cpus()[0]!.model.trim()}, ${os.platform()}, Node ${process.versions.node}.`,
  `Each line is ${ROUNDS} requests, one after another, through the real request handler: session, role check, queries and JSON. Network and page rendering are not in it.`,
  `The target is a p95 under ${LIMIT_MS} ms.`, "",
  "| Screen | p50 ms | p95 ms | Answer KB | |", "|---|---|---|---|---|", ...rows, "", "## Query plans", "", ...explained,
].join("\n"));
console.log(slow ? `${slow} over ${LIMIT_MS} ms` : `All under ${LIMIT_MS} ms`);
process.exit(slow ? 1 : 0);
