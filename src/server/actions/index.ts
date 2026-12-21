import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { dateIn } from "@/domain/dates";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { demoUsage, settings } from "../db/schema";
import { removeFile } from "../documents/files";
import { AppError, postgresCode } from "../errors";
import type { Actor, Context, PublicAction, PublicContext, StaffAction } from "./define";
import * as imports from "./imports";
import * as invoices from "./invoices";
import * as jobs from "./jobs";
import * as payments from "./payments";
import * as people from "./people";
import * as quotes from "./quotes";

/** Every action of the application. A name that is not here cannot be called. */
export const actions = {
  "me": people.me,
  "jobs.board": jobs.board,
  "jobs.list": jobs.list,
  "jobs.get": jobs.get,
  "jobs.create": jobs.create,
  "jobs.update": jobs.update,
  "jobs.move": jobs.move,
  "notes.add": jobs.addNote,
  "files.remove": removeFile,
  "quotes.create": quotes.create,
  "quotes.save": quotes.save,
  "quotes.send": quotes.send,
  "quotes.link": quotes.link,
  "quotes.recordDecision": quotes.recordDecision,
  "public.quote": quotes.publicView,
  "public.decide": quotes.publicDecide,
  "invoices.issueDeposit": invoices.issueDeposit,
  "invoices.issueFinal": invoices.issueFinal,
  "invoices.credit": invoices.credit,
  "invoices.list": invoices.list,
  "payments.record": payments.record,
  "payments.refund": payments.refund,
  "payments.list": payments.list,
  "money.overview": payments.overview,
  "customers.list": people.listCustomers,
  "customers.get": people.getCustomer,
  "customers.update": people.updateCustomer,
  "imports.preview": imports.preview,
  "imports.commit": imports.commit,
  "staff.list": people.listStaff,
  "users.list": people.listUsers,
  "users.create": people.createUser,
  "users.update": people.updateUser,
  "settings.get": people.getSettings,
  "settings.update": people.updateSettings,
} as const;

export type ActionName = keyof typeof actions;
export type ActionInput<N extends ActionName> = z.input<(typeof actions)[N]["input"]>;
export type ActionResult<N extends ActionName> = Awaited<ReturnType<(typeof actions)[N]["run"]>>;

export interface Caller {
  db: Db;
  config: Pick<Config, "secret" | "demo">;
  actor: Actor | null;
  /** Demo visitor behind the call, also when nobody is signed in. */
  visitorId?: string | null;
  now: Date;
}

export const DEMO_WRITES = 300;
export const DEMO_UPLOAD_BYTES = 15 * 1024 * 1024;

async function publicContext({ db, config, now }: Caller): Promise<PublicContext> {
  const [row] = await db.select().from(settings).where(eq(settings.id, 1));
  if (!row) throw new Error("The database has no settings row. Seed it first.");
  return { db, config, now, settings: row, today: dateIn(row.timeZone, now) };
}

/** For uploads and downloads, which are routes and not actions. */
export async function staffContext(caller: Caller): Promise<Context> {
  if (!caller.actor) throw new AppError(401, "sign_in", "Sign in first.");
  return { ...(await publicContext(caller)), actor: caller.actor };
}
export { publicContext };

/** The public demo gives each visitor a limited number of changes. */
export async function countDemoUse({ db, config, actor, visitorId }: Caller, uploadBytes = 0): Promise<void> {
  if (!config.demo) return;
  const id = actor?.visitorId ?? visitorId ?? "unknown";
  const [row] = await db.insert(demoUsage).values({ visitorId: id, writes: 1, uploadBytes })
    .onConflictDoUpdate({
      target: demoUsage.visitorId,
      set: { writes: sql`${demoUsage.writes} + 1`, uploadBytes: sql`${demoUsage.uploadBytes} + ${uploadBytes}` },
    }).returning();
  if (row!.writes > DEMO_WRITES || row!.uploadBytes > DEMO_UPLOAD_BYTES) {
    throw new AppError(429, "demo_limit", "You have used up the changes for one demo visit. The demo resets by itself in a few hours.");
  }
}

/** The one way in: finds the action, checks the role, checks the input, then runs it. */
export async function runAction(name: string, input: unknown, caller: Caller): Promise<unknown> {
  if (!Object.hasOwn(actions, name)) throw new AppError(404, "not_found", "There is no such action.");
  const action = actions[name as ActionName] as unknown as StaffAction | PublicAction;
  if (action.roles !== "public") {
    if (!caller.actor) throw new AppError(401, "sign_in", "Sign in first.");
    if (!action.roles.includes(caller.actor.role)) throw new AppError(403, "not_allowed", "You do not have access to this.");
  }
  const parsed = action.input.safeParse(input);
  if (!parsed.success) {
    throw new AppError(422, "invalid_input", "Some fields are not right.", parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  }
  if (action.writes) await countDemoUse(caller);
  try {
    return action.roles === "public"
      ? await action.run(await publicContext(caller), parsed.data)
      : await action.run(await staffContext(caller), parsed.data);
  } catch (error) {
    if (postgresCode(error) === "23505") throw new AppError(409, "changed_by_someone_else", "Someone else did this at the same moment. Reload and check.");
    throw error;
  }
}

/** The same call with types, for pages and tests. */
export const call = <N extends ActionName>(caller: Caller, name: N, input: ActionInput<N>): Promise<ActionResult<N>> =>
  runAction(name, input, caller) as Promise<ActionResult<N>>;
