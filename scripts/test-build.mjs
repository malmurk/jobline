// Makes a standalone build next to a planted secret and looks for it in the result. npm run test:build
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const WORD = `planted-${"x".repeat(8)}-secret-that-must-stay-here`;
const planted = [path.join(".data", "secret"), path.join(".data", "db", "base", "1", "1234"), ".env.production"];
const made = [];
for (const file of planted) {
  if (existsSync(file)) continue; // never touch what is somebody's own
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, file.startsWith(".env") ? `PLANTED=${WORD}\n` : WORD);
  made.push(file);
}
const problems = [];
try {
  const build = spawnSync("npm run build", { shell: true, stdio: "inherit", env: { ...process.env, STANDALONE: "1", NEXT_TELEMETRY_DISABLED: "1" } });
  if (build.status !== 0) problems.push(`the build ended with ${build.status}`);
  const root = path.join(".next", "standalone");
  const look = (at) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const item = path.join(at, entry.name);
      if (entry.name === ".data" || entry.name.startsWith(".env")) problems.push(`${item} is in the build`);
      if (entry.isDirectory()) look(item);
      else if (entry.isFile() && statSync(item).size < 5_000_000 && readFileSync(item).includes(WORD)) problems.push(`${item} holds the planted secret`);
    }
  };
  if (existsSync(root)) look(root);
  else problems.push("there is no standalone build");
  for (const needed of ["server.js", "drizzle/meta/_journal.json", "workers/sheet.mjs", "samples/workshop-jobs.xlsx", "assets/fonts/Overpass-Bold.ttf"]) if (!existsSync(path.join(root, needed))) problems.push(`${needed} is missing`);
} finally {
  for (const file of made) {
    rmSync(file);
    // Its folders as well, unless there is something else in them.
    for (let at = path.dirname(file); at !== "."; at = path.dirname(at)) if (readdirSync(at).length === 0) rmdirSync(at);
  }
}
console.log(problems.length ? `FAILED\n${problems.slice(0, 20).join("\n")}` : "The standalone build holds what it needs and nothing private.");
process.exit(problems.length ? 1 : 0);
