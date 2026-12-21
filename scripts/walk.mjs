// Opens every page as every role on a running demo and looks for prices in what the crew gets. npm run demo first.
// node scripts/walk.mjs [address]
import { writeFileSync } from "node:fs";

const base = process.argv[2] ?? "http://localhost:4310";
const post = (path, body, cookie = "") =>
  fetch(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, cookie }, body: JSON.stringify(body) });
let bad = 0;
const check = (ok, text) => { if (!ok) bad += 1; console.log(`${ok ? "ok " : "BAD"} ${text}`); };

const OFFICE = ["/jobs/new", "/customers", "/money", "/money/invoices", "/money/payments", "/import"];
for (const role of ["owner", "office", "crew"]) {
  const cookie = (await post("/api/session/view-as", { role })).headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const { jobs } = await (await post("/api/actions/jobs.list", { stage: "installed" }, cookie)).json();
  const pages = ["/board", "/board?search=van&late=true", "/jobs", "/jobs?page=2&stage=closed", `/jobs/${jobs[0].id}`, ...OFFICE, "/settings", "/jobs/not-an-id", "/nothing"];
  for (const path of pages) {
    const start = performance.now();
    const response = await fetch(base + path, { headers: { cookie }, redirect: "manual" });
    const html = await response.text();
    const closed = path === "/jobs/not-an-id" || path === "/nothing" || (role !== "owner" && path === "/settings") || (role === "crew" && OFFICE.includes(path));
    check(response.status === (closed ? 404 : 200), `${role} ${path} ${response.status} ${Math.round(performance.now() - start)} ms, ${Math.round(html.length / 1024)} KB`);
    if (role === "crew") check(!/€|Cents|unitPrice/.test(html), `crew ${path} has no price in the page or its data`);
  }
  if (role === "office") {
    const { office } = await (await post("/api/actions/jobs.get", { jobId: jobs[0].id }, cookie)).json();
    const file = await fetch(`${base}/api/invoices/${office.invoices.at(-1).id}/pdf`, { headers: { cookie } });
    writeFileSync(".cache/walk-invoice.pdf", Buffer.from(await file.arrayBuffer()));
  }
}
const out = await fetch(`${base}/board`, { redirect: "manual" });
check(out.status === 307 && out.headers.get("location") === "/sign-in", `signed out /board goes to ${out.headers.get("location")}`);
check((await fetch(`${base}/q/made-up`)).status === 200, "a wrong approval link gets a plain message");
console.log(bad ? `${bad} problems` : "every page is right");
process.exit(bad ? 1 : 0);
