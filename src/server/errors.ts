/** An error the person can be told about. Anything else becomes a plain "something went wrong". */
export class AppError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 404 | 409 | 413 | 415 | 422 | 429 | 503,
    readonly code: string,
    message: string,
    readonly details?: unknown,
    /** Seconds after which it is worth trying again. */
    readonly retryAfter?: number,
  ) {
    super(message);
    this.name = "AppError";
  }
}

/** By name and not by class: pages, routes and the start are separate bundles, each with an AppError of its own. */
export const isAppError = (error: unknown): error is AppError => error instanceof Error && error.name === "AppError";

export const notFound = (what: string) => new AppError(404, "not_found", `${what} not found.`);

/** Drizzle wraps driver errors; the PostgreSQL code sits on the cause. */
export function postgresCode(error: unknown): string | undefined {
  for (let e = error as { code?: unknown; cause?: unknown } | undefined; e; e = e.cause as typeof e) {
    if (typeof e.code === "string" && /^[0-9A-Z]{5}$/.test(e.code)) return e.code;
  }
  return undefined;
}
