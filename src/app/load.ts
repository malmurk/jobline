// Data for server pages. Pages call the same actions as the browser, so the same rules hold.
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import { call, type ActionInput, type ActionName, type ActionResult } from "@/server/actions";
import { uuid } from "@/server/actions/define";
import { AppError } from "@/server/errors";
import { callerFrom } from "@/server/http";
import { getServer } from "@/server/start";

/** A build tries out every page. Waiting for a real request first keeps it away from the database. */
const server = async () => {
  await connection();
  return getServer();
};

/** One look at the session per page, however many actions the page calls. */
export const caller = cache(async () => callerFrom(await server(), new Headers(await headers())));

export const isDemo = async () => (await server()).config.demo;

export async function load<N extends ActionName>(name: N, input: ActionInput<N>): Promise<ActionResult<N>> {
  const who = await caller();
  try {
    return await call(who, name, input);
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    if (error.status === 401) redirect("/sign-in");
    notFound();
  }
}

export type Search = Promise<Record<string, string | string[] | undefined>>;

/** Address parameters as plain text; a repeated one counts once. */
export async function readSearch(search: Search): Promise<Record<string, string>> {
  return Object.fromEntries(Object.entries(await search).flatMap(([k, v]) => {
    const value = Array.isArray(v) ? v[0] : v;
    return value ? [[k, value]] : [];
  }));
}

/** The filters shared by the board, the list and the export. Anything that is not a real id is left out. */
export const jobFiltersFrom = (s: Record<string, string>) => ({
  search: (s.search ?? "").slice(0, 100), late: s.late === "true", assigneeId: idOrNull(s.assigneeId), customerId: idOrNull(s.customerId),
});
const idOrNull = (value: string | undefined) => (uuid.safeParse(value).success ? value! : null);

export const pageOf = (value: string | undefined): number => Math.min(10_000, Math.max(1, Math.trunc(Number(value)) || 1));
export const PAGE_SIZE = 50;
