// PGlite runs one transaction at a time, so it cannot show a race. The concurrency tests need a
// PostgreSQL server with many connections: TEST_POSTGRES_URL if set, otherwise a throwaway one.
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    postgresUrl: string;
  }
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

export default async function setup(project: Pick<TestProject, "provide">) {
  if (process.env.TEST_POSTGRES_URL) {
    project.provide("postgresUrl", process.env.TEST_POSTGRES_URL);
    return;
  }
  const root = path.join(process.cwd(), ".cache");
  mkdirSync(root, { recursive: true });
  const port = await freePort();
  const log: string[] = [];
  const databaseDir = mkdtempSync(path.join(root, "pg-"));
  const server = new EmbeddedPostgres({
    databaseDir, port, user: "postgres", password: "test", persistent: true, autoRehydrateSymlinks: true,
    initdbFlags: ["--encoding=UTF8", "--no-sync"],
    postgresFlags: ["-c", "fsync=off", "-c", "listen_addresses=127.0.0.1"],
    onLog: (m) => log.push(m), onError: (m) => log.push(String(m)),
  });
  try {
    await server.initialise();
    await server.start();
  } catch (error) {
    throw new Error(`Could not start PostgreSQL for the tests:\n${log.join("")}`, { cause: error });
  }
  project.provide("postgresUrl", `postgres://postgres:test@127.0.0.1:${port}/postgres`);
  return async () => {
    if (process.platform === "win32") {
      // stop() kills the main process here and leaves its children running with the files open.
      const binaries = "@embedded-postgres/windows-x64";
      const { pg_ctl } = (await import(/* @vite-ignore */ binaries)) as { pg_ctl: string };
      execFileSync(pg_ctl, ["stop", "-D", databaseDir, "-m", "fast", "-w"], { stdio: "ignore" });
      Object.assign(server, { process: undefined }); // or its exit hook waits for an exit that has already happened
    } else await server.stop();
    // Windows keeps the files locked for a moment after the server has gone.
    try {
      rmSync(databaseDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch (error) {
      console.warn(`Could not remove ${databaseDir}. It can be deleted by hand: ${(error as Error).message}`);
    }
  };
}
