// How many visitors the public demo holds: starts the built demo on a port and folder of its own, lets visitors in,
// has all of them work at the same time, and measures the server's memory and the disk. Writes docs/DEMO.md.
// npm run build, then: node scripts/demo-load.mjs [visitors]
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { strToU8, zipSync } from "fflate";

const visitors = Number(process.argv[2] ?? 30);
const PORT = Number(process.env.LOAD_PORT ?? 4312);
const base = `http://localhost:${PORT}`;
const folder = path.join(".data", "load");
// Copies of an earlier run are emptied by the demo itself when it starts.
mkdirSync(".cache", { recursive: true });

const log = openSync(".cache/demo-load.log", "w");
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT), "-H", "localhost"], {
  stdio: ["ignore", log, log], env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", DEMO_MODE: "1", APP_ORIGIN: base, DATA_DIR: folder, DATABASE_URL: "" },
});
process.on("exit", () => server.kill());

/** Memory in use by the server process, as the system counts it. */
const memory = () => {
  if (process.platform === "win32") {
    const line = execFileSync("tasklist", ["/FI", `PID eq ${server.pid}`, "/FO", "CSV", "/NH"]).toString();
    return Math.round(Number(/"([^"]+) K"/.exec(line)?.[1].replace(/\D/g, "")) / 1024);
  }
  return Math.round(Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${server.pid}/status`, "utf8"))[1]) / 1024);
};
const disk = (at = folder) => readdirSync(at, { withFileTypes: true }).reduce((sum, e) => {
  try { return sum + (e.isDirectory() ? disk(path.join(at, e.name)) : statSync(path.join(at, e.name)).size); } catch { return sum; }
}, 0);
const mb = (bytes) => Math.round(bytes / 2 ** 20);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const at = (list, share) => list.toSorted((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * share))];

for (let i = 0; ; i++) {
  if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) break;
  if (i > 60) throw new Error("The demo did not start. See .cache/demo-load.log, and run npm run build first.");
  await sleep(500);
}
let peak = 0;
const watch = setInterval(() => { peak = Math.max(peak, memory()); }, 500);
const headers = { origin: base, "content-type": "application/json" };
const times = [];
let turnedAway = 0;

async function enter(role) {
  for (;;) {
    const start = performance.now();
    const response = await fetch(`${base}/api/session/view-as`, { method: "POST", headers, body: JSON.stringify({ role }) });
    await response.text();
    if (response.ok) {
      times.push(performance.now() - start);
      return response.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    }
    if (response.status !== 429 && response.status !== 503) throw new Error(`view-as ${response.status}`);
    turnedAway += 1;
    await sleep(1_000);
  }
}
const act = async (cookie, name, input = {}) => {
  const response = await fetch(`${base}/api/actions/${name}`, { method: "POST", headers: { ...headers, cookie }, body: JSON.stringify(input) });
  if (!response.ok) throw new Error(`${name} ${response.status} ${await response.text()}`);
  return response.json();
};

const before = { memory: memory(), disk: disk() };
const cookies = [await enter("office")];
const alone = times[0];
for (let i = 1; i < visitors; i += 5) cookies.push(...await Promise.all(Array.from({ length: Math.min(5, visitors - i) }, () => enter("office"))));
const inside = { memory: memory(), disk: disk() };

/** What a curious visitor does: look around, import the sample, write a quote. All of them at once. */
const pages = [];
const sample = readFileSync("samples/workshop-jobs.xlsx");
const answers = JSON.parse(readFileSync("samples/workshop-jobs.answers.json", "utf8"));
let refusedReads = 0;
await Promise.all(cookies.map(async (cookie, n) => {
  for (const page of ["/board", "/jobs", "/money", "/import", "/customers"]) {
    const start = performance.now();
    const response = await fetch(base + page, { headers: { cookie } });
    await response.text();
    if (!response.ok) throw new Error(`${page} ${response.status}`);
    pages.push(performance.now() - start);
  }
  let up;
  while (!up) {
    const form = new FormData();
    form.set("file", new File([sample], "jobs.xlsx"));
    const response = await fetch(`${base}/api/imports`, { method: "POST", headers: { origin: base, cookie }, body: form });
    if (response.ok) up = await response.json();
    else if (response.status === 429) { await response.text(); refusedReads += 1; await sleep(500); } else throw new Error(`import ${response.status}`);
  }
  await act(cookie, "imports.commit", { importId: up.importId, mapping: up.mapping, taxBp: 2000, ...answers });
  await act(cookie, "jobs.create", { customer: { name: `Visitor ${n}` }, title: "Mine" });
}));
for (const [n, cookie] of cookies.entries()) {
  const { jobs, total } = await act(cookie, "jobs.list", { search: "visitor" });
  if (total !== 1 || jobs[0].customerName !== `Visitor ${n}`) throw new Error("A visitor sees the job of another one");
}
await sleep(1_000);
clearInterval(watch);
const after = { memory: memory(), disk: disk() };

/** The reader of spreadsheets on its own, with the worst file that is still accepted. */
const files = {
  "[Content_Types].xml": "<Types/>",
  "xl/workbook.xml": '<workbook xmlns:r="r"><sheets><sheet r:id="a"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="a" Type="x/worksheet" Target="s.xml"/><Relationship Id="b" Type="x/sharedStrings" Target="t.xml"/></Relationships>',
  "xl/s.xml": `<worksheet><sheetData>${Array.from({ length: 2_000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>0</v></c></row>`).join("")}</sheetData></worksheet>`,
  "xl/t.xml": `<sst><si><t>${"y".repeat(4_900)}</t></si>${"<si><t>word</t></si>".repeat(1_900_000)}</sst>`,
};
const worst = zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])), { level: 9 });
const limits = { rows: 5010, columns: 60, cell: 5000, text: 10_000_000, unpacked: 40 * 1024 * 1024, cells: 1_000_000 };
const reader = await new Promise((resolve) => {
  const child = spawn(process.execPath, ["--max-old-space-size=256", "--import", "data:text/javascript,process.on('exit',()=>process.stderr.write(String(process.resourceUsage().maxRSS)))", "workers/sheet.mjs", JSON.stringify(limits)]);
  let said = "";
  let size = 0;
  child.stdout.on("data", (c) => { size += c.length; });
  child.stderr.on("data", (c) => { said += c; });
  child.on("close", (code) => resolve({ code, memory: Math.round(Number(said) / 1024), size }));
  child.stdin.end(worst);
});

const lines = [
  "# How many visitors the public demo holds", "",
  `Written by \`node scripts/demo-load.mjs\` on ${new Date().toISOString().slice(0, 10)}. ${os.cpus()[0].model.trim()}, ${os.type()} ${os.release()}, Node.js ${process.version}. Production build, one process.`, "",
  "Every visitor gets a copy of the demo company: a PostgreSQL schema of its own in one PGlite database. The alternative, one PGlite for each visitor, was measured first and costs about 250 MB of memory each, so only 3 or 4 would fit in 1 GB.", "",
  "| | Memory of the server | Data folder |", "|---|---|---|",
  `| Started, nobody inside | ${before.memory} MB | ${mb(before.disk)} MB |`,
  `| ${visitors} visitors inside | ${inside.memory} MB | ${mb(inside.disk)} MB |`,
  `| After all ${visitors} opened five pages, imported the sample and added a job at the same time | ${after.memory} MB | ${mb(after.disk)} MB |`,
  `| Highest seen | ${peak} MB | |`, "",
  "| | |", "|---|---|",
  `| First visitor, alone: time until signed in to an own copy | ${Math.round(alone)} ms |`,
  `| ${visitors} visitors, five arriving together: typical, slowest | ${Math.round(at(times, 0.5))} ms, ${Math.round(Math.max(...times))} ms |`,
  `| Asked to try again because of the queue | ${turnedAway} |`,
  `| Page while all ${visitors} work at once: typical, 95 of 100 | ${Math.round(at(pages, 0.5))} ms, ${Math.round(at(pages, 0.95))} ms |`,
  `| Uploads asked to wait | ${refusedReads} |`,
  `| Reader of spreadsheets, a separate process that lives for one file: a ${Math.round(worst.length / 1024)} KB file that unpacks to nearly 40 MB | ${reader.code === 0 ? `${reader.memory} MB` : `ended by its limit, code ${reader.code}`} |`, "",
  "One reader runs at a time, so the most the demo needs with this many visitors is the highest figure plus one reader. The limits (40 copies, 2 hours idle, 30 MB for a copy, 800 MB for all of them, PostgreSQL's log cut every 16 MB) are in `src/server/demo.ts`.", "",
];
writeFileSync("docs/DEMO.md", lines.join("\n"));
console.log(lines.slice(6).join("\n"));
server.kill();
process.exit(0);
