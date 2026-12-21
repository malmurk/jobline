// One copy of the demo company per visitor: how copies come, stay apart and go.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dateIn, daysBetween } from "@/domain/dates";
import { STAGES } from "@/domain/stages";
import { DEMO, DemoCopies } from "@/server/demo";
import { jobs, notes, settings } from "@/server/db/schema";

let now = new Date("2026-06-15T10:00:00Z");
const pass = (minutes: number) => { now = new Date(now.getTime() + minutes * 60_000); };
const usual = { ...DEMO };
let folder: string;
let demo: DemoCopies;
beforeAll(async () => {
  mkdirSync(".cache", { recursive: true });
  folder = mkdtempSync(path.join(".cache", "demo-"));
  demo = await DemoCopies.open(path.join(folder, "db"), 6, () => now);
});
afterAll(async () => {
  Object.assign(DEMO, usual);
  await demo.close();
  try { rmSync(folder, { recursive: true, force: true, maxRetries: 3 }); } catch { /* Windows may still hold the files; .cache is ignored by git */ }
});
const jobCount = async (id: string) => demo.find(id)!.$count(jobs);

describe("a visitor's copy", () => {
  it("has everything in it and keeps numbering on", async () => {
    const db = await demo.make("ada", null);
    expect(await jobCount("ada")).toBe(400);
    const [job] = await db.select({ id: jobs.id }).from(jobs).limit(1);
    const { rows } = (await db.execute(sql`insert into events (job_id, actor_name, kind, office_only, summary) values (${job!.id}, 'x', 'created', false, 'x') returning id`)) as unknown as { rows: { id: string }[] };
    expect(Number(rows[0]!.id)).toBe((await db.$count(sql`events`)));
    await expect(db.execute(sql`update events set summary = 'y'`)).rejects.toThrow();
  });

  it("does not mix with another one, also when both work at the same moment", async () => {
    for (const id of ["ada", "bob"]) if (!demo.find(id)) await demo.make(id, null);
    const work = async (id: string) => {
      const db = demo.find(id)!;
      for (let i = 0; i < 20; i++) {
        await db.transaction(async (tx) => {
          await tx.update(settings).set({ companyName: `${id} ${i}` });
          const [row] = await tx.select({ name: settings.companyName }).from(settings);
          expect(row!.name).toBe(`${id} ${i}`);
        });
        const [row] = await db.select({ name: settings.companyName }).from(settings);
        expect(row!.name).toBe(`${id} ${i}`);
      }
    };
    await Promise.all([work("ada"), work("bob")]);
    const [row] = await demo.untouched.select({ name: settings.companyName }).from(settings);
    expect(row!.name).toBe("Fernhollow Sign and Print");
    expect(await demo.untouched.$count(notes)).toBeGreaterThan(0);
  });

  it("is deleted when nobody uses it, and kept while somebody does", async () => {
    pass(100);
    expect(demo.find("ada")).not.toBeNull();
    pass(100);
    expect(demo.find("bob")).toBeNull();
    expect(demo.find("ada")).not.toBeNull();
    await demo.make("cleo", null); // bob's tables go now
    expect(demo.count).toBe(2);
    for (let i = 0; i < 4; i++) { pass(60); demo.find("ada"); }
    pass(2);
    expect(demo.find("ada")).toBeNull(); // over six hours old, and idle for a moment
  });
});

describe("places", () => {
  it("run out, and the one that has waited longest makes room", async () => {
    Object.assign(DEMO, { copies: 3 });
    pass(300);
    for (const id of ["p1", "p2", "p3"]) { await demo.make(id, null); pass(1); }
    await expect(demo.make("p4", null)).rejects.toThrow("All places");
    pass(4);
    demo.find("p1");
    await demo.make("p4", null);
    expect(["p1", "p2", "p3", "p4"].map((id) => demo.find(id) !== null)).toEqual([true, false, true, true]);
  });

  it("are limited for one address, which then loses its own oldest copy", async () => {
    Object.assign(DEMO, { copies: 10, perAddress: 2 });
    for (const id of ["q1", "q2", "q3"]) { await demo.make(id, "192.0.2.1"); pass(1); }
    expect(["q1", "q2", "q3", "p4"].map((id) => demo.find(id) !== null)).toEqual([false, true, true, true]);
  });

  it("are not made faster than one after the other", async () => {
    const answers = await Promise.allSettled(Array.from({ length: 9 }, (_, i) => demo.make(`r${i}`, "192.0.2.9")));
    expect(answers.filter((a) => a.status === "rejected").length).toBe(3);
  });

  it("stop taking anything new once the disk space is used up", async () => {
    expect(await demo.hasRoom()).toBe(true);
    const full = await DemoCopies.open(path.join(folder, "full"), 6, () => now);
    Object.assign(DEMO, { bytes: 1024 });
    expect(await full.hasRoom()).toBe(false);
    Object.assign(DEMO, usual);
    await full.close();
  });
});

describe("the demo company", () => {
  it("has 8 late jobs, each late by another number of days, at most two in a stage", async () => {
    const today = dateIn("Europe/Dublin", now);
    const live = (await demo.untouched.select({ stage: jobs.stage, dueOn: jobs.dueOn, orderedOn: jobs.orderedOn }).from(jobs)).filter((j) => STAGES.indexOf(j.stage) < 5);
    const late = live.filter((j) => j.dueOn! < today);
    expect(late.map((j) => daysBetween(j.dueOn!, today)).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 6, 8, 12, 19]);
    expect(Math.max(...[...Map.groupBy(late, (j) => j.stage).values()].map((l) => l.length))).toBe(2);
    expect(late.every((j) => j.orderedOn < j.dueOn!)).toBe(true);
  });
});
