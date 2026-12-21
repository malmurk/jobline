// Measures the main screens with Lighthouse on its mobile settings, on a running demo. npm run demo first.
// node scripts/lighthouse.mjs [address]    Writes docs/LIGHTHOUSE.md. Lighthouse is fetched by npx and is not a dependency.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const VERSION = "13.9.1";
const RUNS = 3;
const base = process.argv[2] ?? "http://localhost:4310";
const headers = { "content-type": "application/json", origin: base };
const signedIn = await fetch(`${base}/api/session/view-as`, { method: "POST", headers, body: JSON.stringify({ role: "owner" }) });
const cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const act = async (name, input) => (await fetch(`${base}/api/actions/${name}`, { method: "POST", headers: { ...headers, cookie }, body: JSON.stringify(input) })).json();
const [job] = (await act("jobs.list", { stage: "installed" })).jobs;
const [quoted] = (await act("jobs.list", { stage: "quoted" })).jobs;
const quote = (await act("jobs.get", { jobId: quoted.id })).office.quotes.find((q) => q.status === "sent");
const link = (await act("quotes.link", { quoteId: quote.id })).path;
const pages = [["Board", "/board"], ["Job", `/jobs/${job.id}`], ["Money", "/money"], ["Customer approval", link], ["Import", "/import"], ["Sign in", "/sign-in"]];

mkdirSync(".cache", { recursive: true });
writeFileSync(".cache/lighthouse-headers.json", JSON.stringify({ cookie }));
const middle = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const rows = [];
let low = 0;
for (const [name, path] of pages) {
  const runs = [];
  for (let i = 0; i < RUNS; i++) {
    const out = `.cache/lighthouse-${name.toLowerCase().replaceAll(" ", "-")}-${i}.json`;
    // One command line for the shell, because npx is a script on Windows. Every part of it is ours.
    const done = spawnSync(`npx --yes lighthouse@${VERSION} "${base}${path}" --quiet --chrome-flags="--headless=new" --only-categories=performance,accessibility,best-practices --extra-headers=.cache/lighthouse-headers.json --output=json --output-path=${out}`, { shell: true, encoding: "utf8" });
    let report;
    try {
      report = JSON.parse(readFileSync(out, "utf8"));
    } catch {
      throw new Error(`Lighthouse wrote no report for ${name}: ${done.stderr}`);
    }
    runs.push(report);
    for (const audit of Object.values(report.audits)) {
      if (i === 0 && audit.score === 0 && report.categories.accessibility.auditRefs.some((r) => r.id === audit.id && r.weight > 0)) console.log(`  ${name}: ${audit.id} ${audit.details?.items?.map((item) => item.node?.selector).join(" | ")}`);
    }
  }
  const score = (category) => Math.round(100 * middle(runs.map((r) => r.categories[category].score)));
  const value = (audit) => middle(runs.map((r) => r.audits[audit].numericValue));
  const line = [name, score("performance"), score("accessibility"), score("best-practices"), `${(value("largest-contentful-paint") / 1000).toFixed(1)} s`, `${Math.round(value("total-blocking-time"))} ms`, value("cumulative-layout-shift").toFixed(3)];
  if (line[1] < 95 || line[2] < 95) low += 1;
  rows.push(`| ${line.join(" | ")} |`);
  console.log(line.join("  "));
}
writeFileSync("docs/LIGHTHOUSE.md", [
  "# Lighthouse", "",
  `Written by \`node scripts/lighthouse.mjs\` on ${new Date().toISOString().slice(0, 10)}, Lighthouse ${VERSION}, mobile settings (slow phone and slow network, simulated), against the demo on the same computer.`,
  `Each figure is the middle one of ${RUNS} runs. The target is 95 or more for performance and accessibility.`, "",
  "| Screen | Performance | Accessibility | Best practices | Largest paint | Blocked | Layout shift |", "|---|---|---|---|---|---|---|", ...rows, "",
].join("\n"));
console.log(low ? `${low} screens under 95` : "every screen at 95 or more");
process.exit(low ? 1 : 0);
