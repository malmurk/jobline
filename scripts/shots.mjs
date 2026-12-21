// Photographs every screen at the widths the design is made for, on a running demo. npm run demo first.
// node scripts/shots.mjs            390 and 1280 px, whole pages, into docs/screens
// node scripts/shots.mjs 768,1920 folder [part of a name]   other widths, somewhere else
import { mkdirSync } from "node:fs";
import path from "node:path";
import { chromium } from "@playwright/test";

const [widths = "390,1280", folder = "docs/screens", only = ""] = process.argv.slice(2);
const base = process.env.BASE_URL ?? "http://localhost:4310";
const HEIGHTS = { 390: 844, 768: 1024, 1280: 800, 1440: 900, 1920: 1080 };
mkdirSync(folder, { recursive: true });
const browser = await chromium.launch({ args: ["--lang=en-GB"], ...(process.env.CI ? {} : { channel: "chrome" }) });
let bad = 0;

/** One signed in person at one width. Two people are needed for the conflict. */
let copy = null;
async function person(width, role) {
  const context = await browser.newContext({ baseURL: base, locale: "en-GB", viewport: { width, height: HEIGHTS[width] ?? 900 }, reducedMotion: "reduce" });
  // Everybody in the pictures works in the same copy of the demo.
  if (copy) await context.addCookies([copy]);
  const page = await context.newPage();
  page.on("pageerror", (e) => { bad += 1; console.log(`BAD ${page.url()} ${e.message}`); });
  page.on("console", (m) => { if (m.type() === "error" && !/status of 4(04|09)/.test(m.text())) { bad += 1; console.log(`BAD ${page.url()} ${m.text()}`); } });
  if (role) await context.request.post("/api/session/view-as", { data: { role }, headers: { origin: base } });
  copy ??= (await context.cookies()).find((c) => c.name === "jobline_visitor") ?? null;
  const act = async (name, data) => {
    const response = await context.request.post(`/api/actions/${name}`, { data, headers: { origin: base } });
    if (!response.ok()) throw new Error(`${name}: ${response.status()} ${await response.text()}`);
    return response.json();
  };
  return { context, page, act };
}

// The conflict makes a job of its own, so it comes last and stays out of the other pictures.
for (const conflict of [false, true]) for (const width of widths.split(",").map(Number)) {
  const wanted = (name) => name.includes(only) && conflict === /conflict|long/.test(name);
  const shoot = async (page, name, fullPage = true) => {
    if (!wanted(name)) return;
    await page.evaluate(() => document.fonts.ready);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (wide > 0) { bad += 1; console.log(`BAD ${name} at ${width}: ${wide} px wider than the screen`); }
    await page.screenshot({ path: path.join(folder, `${name}-${width}.png`), fullPage });
    console.log(`${name}-${width}`);
  };
  const go = async (page, name, address, fullPage) => { if (wanted(name)) { await page.goto(address, { waitUntil: "networkidle" }); await shoot(page, name, fullPage); } };

  const visitor = await person(width);
  if (!copy) await person(width, "owner"); // makes the copy
  await go(visitor.page, "sign-in", "/sign-in", false);
  await go(visitor.page, "approval-dead-link", "/q/made-up", false);

  const { context, page, act } = await person(width, "owner");
  const jobs = async (input) => (await act("jobs.list", input)).jobs;
  await go(page, "board", "/board", false);
  await context.addCookies([{ name: "jobline_board", value: "compact", url: base }]);
  await go(page, "board-compact", "/board", false);
  await context.clearCookies({ name: "jobline_board" });
  await go(page, "board-nothing-found", "/board?search=zeppelin", false);
  await go(page, "jobs", "/jobs", false);
  await go(page, "jobs-late", "/jobs?late=true", false);
  await go(page, "customers", "/customers", false);
  await go(page, "money", "/money", false);
  await go(page, "invoices", "/money/invoices", false);
  await go(page, "payments", "/money/payments", false);
  await go(page, "settings", "/settings");
  await go(page, "new-job", "/jobs/new");
  await go(page, "not-found", "/jobs/nothing", false);

  const installed = (await jobs({ stage: "installed" })).find((j) => j.money.owedCents > 0);
  await go(page, "job-installed", `/jobs/${installed.id}`);
  const late = (await jobs({ stage: "in_production", late: true }))[0] ?? (await jobs({ stage: "in_production" }))[0];
  await go(page, "job", `/jobs/${late.id}`);
  const enquiry = (await jobs({ stage: "enquiry" }))[0];
  await go(page, "job-new-enquiry", `/jobs/${enquiry.id}`);
  const sent = (await jobs({ stage: "quoted" }))[0];
  const quote = (await act("jobs.get", { jobId: sent.id })).office.quotes.find((q) => q.status === "sent");
  await visitor.context.addCookies([copy]);
  await go(visitor.page, "approval", (await act("quotes.link", { quoteId: quote.id })).path);

  if (wanted("import")) {
    await page.goto("/import", { waitUntil: "networkidle" });
    await shoot(page, "import-start", false);
    await page.getByLabel("Spreadsheet, XLSX or CSV").setInputFiles("samples/workshop-jobs.xlsx");
    await page.getByRole("button", { name: "Upload and check" }).click();
    await page.getByText("to fix").waitFor();
    await shoot(page, "import-check");
  }
  if (wanted("conflict") || wanted("long")) {
    const title = "Illuminated fascia, projecting sign, window graphics and full set of wayfinding for the refurbished north entrance";
    const { jobId } = await act("jobs.create", { customer: { name: "The Worshipful Company of Saltmarsh and Withycombe Independent Bookbinders" }, title, address: "Unit 14b, The Old Tannery Yard, Upper Saltmarsh Street, Withycombe" });
    await go(page, "job-long-names", `/jobs/${jobId}`);
    await page.goto(`/jobs/${jobId}`, { waitUntil: "networkidle" });
    const other = await person(width, "office");
    await other.act("jobs.update", { jobId, version: 1, changes: { title: "Fascia, north entrance, 4.2 m", dueOn: "2027-02-12" } });
    await page.getByLabel("Title").fill("Fascia, north entrance, 4.6 m");
    await page.getByLabel("Site address").fill("2 Quay Street, Saltmarsh");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByRole("form", { name: "Two versions" }).waitFor();
    await shoot(page, "conflict", false);
    await act("jobs.move", { jobId, from: "enquiry", to: "closed", outcome: "lost" });
  }
  const crew = await person(width, "crew");
  await go(crew.page, "crew-board", "/board", false);
  const own = (await (await crew.context.request.post("/api/actions/jobs.list", { data: { late: true }, headers: { origin: base } })).json()).jobs[0];
  if (own) await go(crew.page, "crew-job", `/jobs/${own.id}`);
}
await browser.close();
console.log(bad ? `${bad} problems` : "no page errors, and nothing wider than its screen");
process.exit(bad ? 1 : 0);
