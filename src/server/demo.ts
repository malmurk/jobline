import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { schemaDb, startPglite, tablesFor, type Db } from "./db/client";
import { AppError } from "./errors";
import { DEMO_SIZE, seed } from "./seed";

const MINUTE = 60_000;
export const DEMO = {
  /** Visitors at the same time. Each one is a schema with about 4 MB on disk; docs/DEMO.md has the measurements. */
  copies: 40,
  /** A copy nobody has used for this long is deleted. */
  idleMs: 120 * MINUTE,
  /** When all places are taken, the copy that has waited longest makes room, but not before this. */
  makeRoomMs: 5 * MINUTE,
  /** Places for one network address, known only behind a trusted proxy. */
  perAddress: 8,
  /** The whole database folder. Above this no visitor can add anything. */
  bytes: 800 * 1024 * 1024,
};

const MARKER = "JOBLINE_DEMO";
export const isDemoFolder = (folder: string): boolean => existsSync(path.join(folder, MARKER));

/** Demo mode works on a database it made itself and on nothing else. Checked before the database is opened. */
function refuseOthers(folder: string) {
  if (!existsSync(folder) || readdirSync(folder).length === 0 || isDemoFolder(folder)) return;
  throw new Error(`DEMO_MODE=1, but the database in ${folder} was not made by the demo, so it is left alone and nothing was changed. Take DEMO_MODE out to use that database, or set DATA_DIR to an empty folder for the demo.`);
}

interface Copy {
  schema: string;
  db: Db;
  address: string | null;
  madeAt: number;
  usedAt: number;
}

/** The public demo: every visitor works in a copy of the demo company that nobody else can see. */
export class DemoCopies {
  private readonly copies = new Map<string, Copy>();
  private template!: { schema: string; db: Db; madeAt: number };
  private line: Promise<unknown> = Promise.resolve();
  private inLine = 0;
  private dropped = 0;
  private size = { at: 0, bytes: Promise.resolve(0) };
  private readonly timer: NodeJS.Timeout;

  private constructor(private readonly client: PGlite, private readonly folder: string, private readonly lifeMs: number, private readonly clock: () => Date) {
    this.timer = setInterval(() => void this.next(() => this.sweep()).catch(console.error), 5 * MINUTE).unref();
  }

  static async open(folder: string, hours: number, clock: () => Date): Promise<DemoCopies> {
    refuseOthers(folder);
    const client = await startPglite(folder);
    writeFileSync(path.join(folder, MARKER), "This database belongs to the public demo of Jobline. It is emptied without asking.\n");
    await client.exec("create extension if not exists pg_trgm");
    const demo = new DemoCopies(client, folder, hours * 60 * MINUTE, clock);
    // Copies of an earlier run belong to nobody any more.
    const { rows } = await client.query<{ name: string }>("select nspname as name from pg_namespace where nspname like 'demo\\_%'");
    for (const { name } of rows) await demo.drop(name);
    await demo.renewTemplate();
    return demo;
  }

  /** The untouched demo company. Requests without a copy see this one, and nobody can sign in to it. */
  get untouched(): Db {
    return this.template.db;
  }
  get count(): number {
    return this.copies.size;
  }

  /** The visitor's own copy, if it is still there. */
  find(visitorId: string | null): Db | null {
    const copy = visitorId === null ? undefined : this.copies.get(visitorId);
    const now = this.clock().getTime();
    if (!copy || this.isOver(copy, now)) return null;
    copy.usedAt = now;
    return copy.db;
  }

  /** Makes a copy for a new visitor. One at a time, and a long queue is turned away. */
  async make(visitorId: string, address: string | null): Promise<Db> {
    if (this.inLine >= 6) throw new AppError(429, "demo_busy", "Many people are opening the demo right now. Try again in a moment.");
    return this.next(async () => {
      await this.sweep();
      const mine = address === null ? [] : [...this.copies].filter(([, c]) => c.address === address);
      if (mine.length >= DEMO.perAddress) await this.remove(longestIdle(mine)[0]);
      if (this.copies.size >= DEMO.copies) {
        const [id, copy] = longestIdle([...this.copies]);
        if (this.clock().getTime() - copy.usedAt < DEMO.makeRoomMs) throw new AppError(429, "demo_busy", "All places in the demo are taken. Try again in a few minutes.");
        await this.remove(id);
      }
      const schema = newName();
      await this.fill(schema, this.template.schema);
      const now = this.clock().getTime();
      const copy = { schema, db: await schemaDb(this.client, schema), address, madeAt: now, usedAt: now };
      this.copies.set(visitorId, copy);
      return copy.db;
    });
  }

  /** False once the database folder is full. Looked at every 10 seconds at most. */
  async hasRoom(): Promise<boolean> {
    const now = Date.now();
    if (now - this.size.at > 10_000) this.size = { at: now, bytes: this.measure() };
    return (await this.size.bytes) < DEMO.bytes;
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.line.catch(() => undefined);
    await this.client.close();
  }

  private isOver(copy: Copy, now: number): boolean {
    const idle = now - copy.usedAt;
    return idle > DEMO.idleMs || (now - copy.madeAt > this.lifeMs && idle > MINUTE);
  }

  private async sweep(): Promise<void> {
    const now = this.clock().getTime();
    for (const [id, copy] of [...this.copies]) if (this.isOver(copy, now)) await this.remove(id);
    // The dates in the demo company follow the calendar, so it is written again after some hours.
    if (now - this.template.madeAt > this.lifeMs) await this.renewTemplate();
    if (this.dropped >= 10) {
      // Dropped tables leave dead rows in PostgreSQL's own lists, and nothing here cleans up by itself.
      this.dropped = 0;
      await this.client.exec("vacuum");
    }
  }

  private async renewTemplate(): Promise<void> {
    const old = this.template as { schema: string } | undefined;
    const schema = newName();
    await this.fill(schema, null);
    const db = await schemaDb(this.client, schema);
    const now = this.clock();
    await seed(db, DEMO_SIZE, now);
    this.template = { schema, db, madeAt: now.getTime() };
    if (old) await this.drop(old.schema);
  }

  /** New tables, with the rows of another schema when one is given. */
  private async fill(schema: string, from: string | null): Promise<void> {
    const tables = tablesFor(schema);
    await this.client.transaction(async (tx) => {
      await tx.exec(`create schema "${schema}"; set local search_path to "${schema}", public; ${tables}`);
      if (!from) return;
      const { rows } = await tx.query<{ name: string }>("select tablename as name from pg_tables where schemaname = $1", [from]);
      // The rows are known to fit together, so foreign keys are not looked up again for each one.
      await tx.exec(`set local session_replication_role = replica; ${rows.map(({ name }) => `insert into "${schema}"."${name}" select * from "${from}"."${name}";`).join(" ")}`);
      const { rows: counted } = await tx.query<{ table: string; column: string }>(
        "select table_name as table, column_name as column from information_schema.columns where table_schema = $1 and (column_default like 'nextval%' or is_identity = 'YES')", [schema]);
      for (const c of counted) await tx.exec(`select setval(pg_get_serial_sequence('"${schema}"."${c.table}"', '${c.column}'), (select coalesce(max("${c.column}"), 0) + 1 from "${schema}"."${c.table}"), false)`);
    });
  }

  private async remove(visitorId: string): Promise<void> {
    const copy = this.copies.get(visitorId);
    if (!copy) return;
    this.copies.delete(visitorId);
    await this.drop(copy.schema);
  }

  private async drop(schema: string): Promise<void> {
    await this.client.exec(`set client_min_messages to warning; drop schema if exists "${schema}" cascade`);
    this.dropped += 1;
  }

  private async measure(): Promise<number> {
    const bytes = await folderBytes(this.folder);
    if (bytes < DEMO.bytes) return bytes;
    await this.client.exec("checkpoint"); // lets go of the log and of deleted files
    return folderBytes(this.folder);
  }

  private next<T>(task: () => Promise<T>): Promise<T> {
    this.inLine += 1;
    const done = this.line.then(task, task).finally(() => { this.inLine -= 1; });
    this.line = done.catch(() => undefined);
    return done;
  }
}

/** Never taken from the visitor's cookie, because it becomes part of SQL. */
const newName = () => `demo_${randomBytes(8).toString("hex")}`;
const longestIdle = (list: [string, Copy][]) => list.reduce((a, b) => (b[1].usedAt < a[1].usedAt ? b : a));

async function folderBytes(folder: string): Promise<number> {
  const sizes = await Promise.all((await readdir(folder, { withFileTypes: true }).catch(() => [])).map((e) => {
    const item = path.join(folder, e.name);
    return e.isDirectory() ? folderBytes(item) : stat(item).then((s) => s.size, () => 0); // a file may go while we look
  }));
  return sizes.reduce((a, b) => a + b, 0);
}
