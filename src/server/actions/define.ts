import { z } from "zod";
import { isIsoDate } from "@/domain/dates";
import { MAX_CENTS } from "@/domain/money";
import type { Role } from "@/domain/roles";
import type { Config } from "../config";
import type { Db } from "../db/client";
import type { settings } from "../db/schema";

export interface Actor {
  id: string;
  name: string;
  role: Role;
  visitorId: string | null;
}

export interface Context {
  db: Db;
  actor: Actor;
  now: Date;
  /** Today in the company's time zone. */
  today: string;
  settings: typeof settings.$inferSelect;
  config: Pick<Config, "secret" | "demo">;
}

/** For actions a customer calls from an approval link: there is no signed-in person. */
export type PublicContext = Omit<Context, "actor">;

interface Common<S extends z.ZodType> {
  summary: string;
  input: S;
  /** True when it changes data. Counts towards the demo cap. */
  writes: boolean;
  /** Works through a whole spreadsheet. These wait for their turn, see limits.ts. */
  heavy?: true;
  /** Error codes it can answer with, on top of the general ones. */
  errors: readonly string[];
}

export interface StaffAction<S extends z.ZodType = z.ZodType, R = unknown> extends Common<S> {
  roles: readonly Role[];
  run(context: Context, input: z.output<S>): Promise<R>;
}

export interface PublicAction<S extends z.ZodType = z.ZodType, R = unknown> extends Common<S> {
  roles: "public";
  run(context: PublicContext, input: z.output<S>): Promise<R>;
}

export const staff = <S extends z.ZodType, R>(action: StaffAction<S, R>): StaffAction<S, R> => action;
export const open = <S extends z.ZodType, R>(
  action: Omit<PublicAction<S, R>, "roles">,
): PublicAction<S, R> => ({ ...action, roles: "public" });

export const EVERYONE = ["owner", "office", "crew"] as const;
export const OFFICE = ["owner", "office"] as const;
export const OWNER = ["owner"] as const;

export const uuid = z.uuid();
export const isoDate = z.string().refine(isIsoDate, "Use a real date as YYYY-MM-DD");
export const line = (max: number) => z.string().trim().max(max);
export const required = (max: number) => line(max).min(1);
export const amount = z.int().min(1).max(MAX_CENTS);
export const basisPoints = z.int().min(0).max(10_000);
export const page = z.object({
  limit: z.int().min(1).max(100).default(50),
  offset: z.int().min(0).max(1_000_000).default(0),
});
