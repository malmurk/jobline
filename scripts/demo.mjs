// The one command: npm run demo. Builds when needed and starts the demo on http://localhost:4310.
// The database is a folder (.data/demo). Delete it, or run with --fresh, to start again.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
const port = process.env.PORT || "4310";
const next = path.join(root, "node_modules", "next", "dist", "bin", "next");
if (!existsSync(next)) {
  console.error("Run npm install first.");
  process.exit(1);
}

const newest = (item) => {
  const info = statSync(item);
  return info.isDirectory() ? Math.max(0, ...readdirSync(item).map((name) => newest(path.join(item, name)))) : info.mtimeMs;
};
const built = path.join(".next", "BUILD_ID");
if (!existsSync(built) || ["src", "next.config.ts", "package-lock.json"].some((item) => newest(item) > statSync(built).mtimeMs)) {
  console.log("Building. This takes about a minute the first time.");
  const build = spawnSync(process.execPath, [next, "build"], { stdio: "inherit", env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" } });
  if (build.status !== 0) process.exit(build.status ?? 1);
}

const dataFolder = process.env.DATA_DIR || path.join(".data", "demo");
if (process.argv.includes("--fresh")) rmSync(dataFolder, { recursive: true, force: true });

// Only this computer can reach it: next start would listen on every network card.
const server = spawn(process.execPath, [next, "start", "-p", port, "-H", "localhost"], {
  stdio: "inherit",
  env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1", DEMO_MODE: "1", APP_ORIGIN: `http://localhost:${port}`, DATA_DIR: dataFolder },
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => server.kill(signal));
server.on("exit", (code) => process.exit(code ?? 0));
