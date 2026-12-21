// Takes each protection out in turn and checks that its test fails. Writes docs/TRAPS.md.
// npm run prove            all of them
// npm run prove -- formula  only the named ones, without writing the document
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import startPostgres from "../tests/helpers/postgres";
import { mutations, type Mutation } from "../tests/mutations";

const AT_ONCE = 3;
const only = process.argv.slice(2);
const chosen = only.length ? mutations.filter((m) => only.includes(m.name)) : mutations;

interface Report {
  numPassedTests: number;
  numFailedTests: number;
  testResults: { message?: string; assertionResults: { title: string; status: string; failureMessages: string[] }[] }[];
}

/** Checked first, so a protection that was renamed is not mistaken for a test that failed. */
for (const m of chosen) for (const e of m.edits) {
  const found = readFileSync(e.file, "utf8").replaceAll("\r\n", "\n").split(e.from).length - 1;
  if (found !== 1) throw new Error(`${m.name}: the text to remove appears ${found} times in ${e.file}`);
}

function run(m: Mutation, mutated: boolean): Promise<Report> {
  const output = `.cache/prove-${m.name}-${mutated ? "without" : "with"}.json`;
  mkdirSync(".cache", { recursive: true });
  rmSync(output, { force: true });
  const title = m.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["node_modules/vitest/vitest.mjs", "run", m.test, "-t", title, "--reporter=json", `--outputFile=${output}`], {
      env: { ...process.env, TEST_POSTGRES_URL: postgresUrl, MUTATE: mutated ? m.name : "" }, stdio: "ignore",
    });
    child.on("error", reject).on("exit", () => {
      try {
        resolve(JSON.parse(readFileSync(output, "utf8")) as Report);
      } catch (error) {
        reject(new Error(`${m.name}: Vitest wrote no report`, { cause: error }));
      }
    });
  });
}

// One PostgreSQL for all runs instead of a new one for each.
let postgresUrl = "";
const stopPostgres = await startPostgres({ provide: (_, url) => { postgresUrl = url; } });

const firstLine = (message: string) => message.replace(/\u001b\[\d+m/g, "").split("\n")[0]!.replaceAll("|", "\\|").slice(0, 170);

interface Proof {
  ok: boolean;
  passedBefore: number;
  failed: number;
  said: string;
}
const proofs = new Map<string, Proof>();
const queue = [...chosen];
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let m = queue.shift(); m; m = queue.shift()) {
    const before = await run(m, false);
    const after = await run(m, true);
    const failures = after.testResults.flatMap((r) => r.assertionResults).filter((a) => a.status === "failed");
    const said = failures[0]?.failureMessages[0] ?? after.testResults.find((r) => r.message)?.message ?? "";
    const ok = before.numFailedTests === 0 && before.numPassedTests > 0 && failures.length > 0;
    proofs.set(m.name, { ok, passedBefore: before.numPassedTests, failed: failures.length, said: firstLine(said) });
    console.log(`${ok ? "proved " : "NOT PROVED"} ${m.name}: ${before.numPassedTests} passed with it, ${failures.length} failed without it. ${firstLine(said)}`);
  }
}));

await stopPostgres?.();

const missing = chosen.filter((m) => !proofs.get(m.name)!.ok);
if (only.length === 0 && missing.length === 0) {
  const rows = mutations.map((m) => {
    const p = proofs.get(m.name)!;
    return `| ${m.trap} | ${m.removed} | \`${m.edits[0]!.file}\` | \`${m.test}\` "${m.title}" | ${p.passedBefore} passed, then ${p.failed} failed | \`${p.said}\` |`;
  });
  mkdirSync("docs", { recursive: true });
  writeFileSync("docs/TRAPS.md", [
    "# Protections and the tests that miss them",
    "",
    "Written by `npm run prove`. For each line the script runs the named test, takes the protection out of the code in memory, runs the test again and expects it to fail.",
    "The list is in `tests/mutations.ts`.",
    "",
    "| Protects against | Protection taken out | File | Test | Result | First message without it |",
    "|---|---|---|---|---|---|",
    ...rows, "",
  ].join("\n"));
}
console.log(`${chosen.length - missing.length} of ${chosen.length} proved`);
process.exit(missing.length ? 1 : 0);
