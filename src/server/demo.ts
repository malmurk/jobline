import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { schemaDb, startPglite, tablesFor, type Db } from "./db/client";
import { AppError } from "./errors";
import { Rate } from "./limits";
import { DEMO_SIZE, seed } from "./seed";

const MB = 1024 * 1024;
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
  /** New copies for one network address. Reloading and more tabs use the copy that is there, so they never count. */
  newPerAddress: { most: 30, ms: 60 * MINUTE },
  /** New copies for everybody together. Making one keeps the server busy for a third of a second. */
  newInAll: { most: 60, ms: 3 * MINUTE },
  /** New copies waiting to be made. One network gets half of it, so there is always a place in line for somebody else. */
  waiting: 12,
  /** The database folder without PostgreSQL's own log. Above this nobody can add anything until copies expire. */
  bytes: 800 * MB,
  /** One copy. Above this its visitor cannot change anything more, and the others do not notice. */
  copyBytes: 30 * MB,
  /** Kept back in each copy, so that a visitor who has used it up can still change the role. */
  sessionBytes: 10 * MB,
  /** PostgreSQL's log is cut after this much. Nothing in PGlite does that by itself. */
  logBytes: 16 * MB,
};

const EVERYBODY = "everybody";
const MARKER = "JOBLINE_DEMO";
export const isDemoFolder = (folder: string): boolean => existsSync(path.join(folder, MARKER));

/** Demo mode works in a folder it marked itself and in no other. Checked before anything is written. */
function refuseOthers(folder: string) {
  if (!existsSync(folder) || readdirSync(folder).length === 0 || isDemoFolder(folder)) return;
  throw new Error(`DEMO_MODE=1, but the database in ${folder} was not made by the demo, so it is left alone and nothing was changed. Take DEMO_MODE out to use that database, or set DATA_DIR to an empty folder for the demo.`);
}

/**
 * Every start makes the database new. Copies of an earlier run belong to nobody any more, and a start that was cut
 * off half way leaves nothing the next one could trip over: the mark is written first and never deleted.
 */
function startOver(folder: string) {
  mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(folder, MARKER), "This database belongs to the public demo of Jobline. It is deleted and made again at every start.\n");
  for (const name of readdirSync(folder)) if (name !== MARKER) rmSync(path.join(folder, name), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

interface Copy {
  schema: string;
  db: Db;
  address: string | null;
  madeAt: number;
  usedAt: number;
  size: { at: number; changes: number; bytes: Promise<number> };
}

const seconds = (ms: number) => Math.max(1, Math.ceil(ms / 1_000));
const inMinutes = (ms: number) => (ms <= MINUTE ? "in a minute" : `in ${Math.ceil(ms / MINUTE)} minutes`);
const full = (what: string, ms: number) => new AppError(503, "demo_full", `${what} Try again ${inMinutes(ms)}.`, undefined, seconds(ms));

/** The public demo: every visitor works in a copy of the demo company that nobody else can see. */
export class DemoCopies {
  private readonly copies = new Map<string, Copy>();
  private template!: { schema: string; db: Db; madeAt: number };
  private line: Promise<unknown> = Promise.resolve();
  /** The networks of those who wait for a new copy. */
  private readonly waiting: (string | null)[] = [];
  private dropped = 0;
  private size = { at: 0, bytes: Promise.resolve(0) };
  private readonly made = new Rate();
  private log = { cutAt: "0/0", cutting: null as Promise<void> | null };
  private readonly timer: NodeJS.Timeout;

  private constructor(private readonly client: PGlite, private readonly folder: string, private readonly lifeMs: number, private readonly clock: () => Date) {
    this.timer = setInterval(() => void this.next(() => this.sweep()).catch(console.error), MINUTE).unref();
  }

  static async open(folder: string, hours: number, clock: () => Date): Promise<DemoCopies> {
    refuseOthers(folder);
    startOver(folder);
    const client = await startPglite(folder);
    await client.exec("create extension if not exists pg_trgm");
    const demo = new DemoCopies(client, folder, hours * 60 * MINUTE, clock);
    await demo.renewTemplate();
    await demo.cutLog();
    return demo;
  }

  /** The demo company every copy is made from. Requests without a copy see this one, and the database lets nobody change it. */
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

  /** Makes a copy for a new visitor. One at a time, and only so many in a while: each one costs time and disk. */
  async make(visitorId: string, address: string | null): Promise<Db> {
    const tooMany = this.tooMany(address);
    if (tooMany) throw tooMany;
    if (this.waiting.length >= DEMO.waiting || this.waiting.filter((w) => w === address).length >= DEMO.waiting / 2) throw new AppError(429, "demo_busy", "Many people are opening the demo right now. Try again in a moment.", undefined, 3);
    const names = [EVERYBODY, ...(address === null ? [] : [address])];
    const asked = this.clock().getTime();
    // Counted before the work, so requests that arrive together cannot slip under the limit.
    for (const name of names) this.made.add(name, asked);
    this.waiting.push(address);
    try {
      return await this.next(() => this.enter(visitorId, address));
    } catch (error) {
      for (const name of names) this.made.takeBack(name, asked);
      throw error;
    } finally {
      this.waiting.splice(this.waiting.indexOf(address), 1);
    }
  }

  /** What a visitor without a copy would be told right now. Null when there is a place. */
  async closedFor(visitorId: string | null, address: string | null): Promise<AppError | null> {
    if (this.find(visitorId)) return null;
    return this.tooMany(address) ?? (this.from(address).length >= DEMO.perAddress ? null : this.noPlace());
  }

  /** False once the data of all visitors has filled its space. Looked at every 10 seconds at most. */
  async hasRoom(): Promise<boolean> {
    const now = Date.now();
    if (now - this.size.at > 10_000) this.size = { at: now, bytes: folderBytes(this.folder) };
    return (await this.size.bytes) < DEMO.bytes;
  }

  /** Before every change: refuses it when the disk for all copies, or this copy, is full. */
  async checkRoom(visitorId: string | null): Promise<void> {
    await this.keepLogShort();
    if (!(await this.hasRoom())) throw full("The demo is full.", this.untilRoom());
    await this.checkCopy(visitorId, DEMO.copyBytes);
  }

  async checkCopy(visitorId: string | null, most: number): Promise<void> {
    const copy = visitorId === null ? undefined : this.copies.get(visitorId);
    if (!copy) return;
    const now = Date.now();
    copy.size.changes += 1;
    // Looking takes some 30 ms, so not every time.
    if (now - copy.size.at > 15_000 || copy.size.changes > 10) copy.size = { at: now, changes: 0, bytes: this.copyBytes(copy.schema) };
    if ((await copy.size.bytes) >= most) throw new AppError(429, "demo_limit", "You have used up the space for one demo visit. The demo resets by itself in a few hours.");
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

  private from(address: string | null): [string, Copy][] {
    return address === null ? [] : [...this.copies].filter(([, c]) => c.address === address);
  }

  private tooMany(address: string | null): AppError | null {
    const now = this.clock().getTime();
    const mine = address === null ? 0 : this.made.wait(address, DEMO.newPerAddress, now);
    if (mine) return new AppError(429, "demo_busy", `The demo was opened too often from your network. Try again ${inMinutes(mine)}.`, undefined, seconds(mine));
    const all = this.made.wait(EVERYBODY, DEMO.newInAll, now);
    return all ? full("Many people are opening the demo right now.", all) : null;
  }

  /** Time until the copy that has waited longest makes room for somebody else. */
  private untilRoom(): number {
    const now = this.clock().getTime();
    if (this.copies.size === 0) return MINUTE;
    return Math.max(0, Math.min(...[...this.copies.values()].map((c) => (this.isOver(c, now) ? 0 : DEMO.makeRoomMs - (now - c.usedAt)))));
  }

  private async noPlace(): Promise<AppError | null> {
    const taken = this.copies.size >= DEMO.copies;
    if (!taken && await this.hasRoom()) return null;
    const wait = this.untilRoom();
    return wait > 0 ? full(taken ? "All places in the demo are taken." : "The demo is full.", wait) : null;
  }

  private async enter(visitorId: string, address: string | null): Promise<Db> {
    await this.sweep();
    const mine = this.from(address);
    if (mine.length >= DEMO.perAddress) await this.remove(longestIdle(mine)[0]);
    while (this.copies.size >= DEMO.copies || !(await this.hasRoom())) {
      const closed = await this.noPlace();
      if (closed) throw closed;
      await this.remove(longestIdle([...this.copies])[0]);
    }
    const schema = newName();
    await this.fill(schema, this.template.schema);
    const now = this.clock().getTime();
    const copy = { schema, db: await schemaDb(this.client, schema), address, madeAt: now, usedAt: now, size: { at: 0, changes: 0, bytes: Promise.resolve(0) } };
    this.copies.set(visitorId, copy);
    await this.keepLogShort();
    return copy.db;
  }

  private async sweep(): Promise<void> {
    const now = this.clock().getTime();
    for (const [id, copy] of [...this.copies]) if (this.isOver(copy, now)) await this.remove(id);
    // The dates in the demo company follow the calendar, so it is written again after some hours.
    if (now - this.template.madeAt > this.lifeMs) await this.renewTemplate();
    if (this.dropped >= 10) {
      // Dropped tables leave dead rows in PostgreSQL's own lists, and nothing here cleans up by itself.
      // Only those lists: the tables of visitors are soon dropped, and going through them would fill the log.
      this.dropped = 0;
      const { rows } = await this.client.query<{ name: string }>("select relname as name from pg_class where relnamespace = 'pg_catalog'::regnamespace and relkind = 'r'");
      await this.client.exec(`vacuum ${rows.map(({ name }) => `pg_catalog."${name}"`).join(", ")}`);
    }
    this.made.forgetBefore(now - DEMO.newPerAddress.ms);
    await this.keepLogShort();
  }

  private async renewTemplate(): Promise<void> {
    const old = this.template as { schema: string } | undefined;
    const schema = newName();
    await this.fill(schema, null);
    const now = this.clock();
    await seed(await schemaDb(this.client, schema), DEMO_SIZE, now);
    this.template = { schema, db: await schemaDb(this.client, schema, "read only"), madeAt: now.getTime() };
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
    this.size.at = 0; // there may be room again
  }

  private async drop(schema: string): Promise<void> {
    await this.client.exec(`set client_min_messages to warning; drop schema if exists "${schema}" cascade`);
    this.dropped += 1;
    await this.keepLogShort();
  }

  private async copyBytes(schema: string): Promise<number> {
    const { rows } = await this.client.query<{ bytes: string | null }>("select sum(pg_total_relation_size(c.oid)) as bytes from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = $1 and c.relkind = 'r'", [schema]);
    return Number(rows[0]?.bytes ?? 0);
  }

  private async keepLogShort(): Promise<void> {
    const { rows } = await this.client.query<{ bytes: string }>("select pg_wal_lsn_diff(pg_current_wal_insert_lsn(), $1::pg_lsn) as bytes", [this.log.cutAt]);
    if (Number(rows[0]!.bytes) > DEMO.logBytes) await this.cutLog();
  }

  /** After a checkpoint PostgreSQL uses the old log files again instead of adding new ones. */
  private cutLog(): Promise<void> {
    return (this.log.cutting ??= (async () => {
      await this.client.exec("checkpoint");
      const { rows } = await this.client.query<{ at: string }>("select pg_current_wal_insert_lsn()::text as at");
      this.log.cutAt = rows[0]!.at;
    })().finally(() => { this.log.cutting = null; }));
  }

  private next<T>(task: () => Promise<T>): Promise<T> {
    const done = this.line.then(task, task);
    this.line = done.catch(() => undefined);
    return done;
  }
}

/** Never taken from the visitor's cookie, because it becomes part of SQL. */
const newName = () => `demo_${randomBytes(8).toString("hex")}`;
const longestIdle = (list: [string, Copy][]) => list.reduce((a, b) => (b[1].usedAt < a[1].usedAt ? b : a));

/** Without PostgreSQL's log: its length is kept in check on its own, and it says nothing about how much visitors have stored. */
async function folderBytes(folder: string): Promise<number> {
  const sizes = await Promise.all((await readdir(folder, { withFileTypes: true }).catch(() => [])).map((e) => {
    const item = path.join(folder, e.name);
    if (e.name === "pg_wal") return 0;
    return e.isDirectory() ? folderBytes(item) : stat(item).then((s) => s.size, () => 0); // a file may go while we look
  }));
  return sizes.reduce((a, b) => a + b, 0);
}
