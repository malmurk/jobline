"use client";
// How the browser talks to the server. No markup here: views decide how things look.
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import type { ActionInput, ActionName, ActionResult } from "@/server/actions";

/** Dates arrive as text. */
export type Json<T> = T extends Date ? string : T extends (infer U)[] ? Json<U>[] : T extends object ? { [K in keyof T]: Json<T[K]> } : T;

export class ApiError extends Error {
  constructor(readonly code: string, message: string, readonly details: unknown) {
    super(message);
  }
}

async function send<T>(path: string, init: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError("offline", "No answer from the server. Check your connection and try again.", null);
  }
  const body = (await response.json().catch(() => null)) as { error?: { code: string; message: string; details?: unknown } } | null;
  if (response.ok) return body as T;
  if (response.status === 401 && !path.startsWith("/api/session")) window.location.assign("/sign-in");
  throw new ApiError(body?.error?.code ?? "server_error", body?.error?.message ?? "Something went wrong. Try again.", body?.error?.details);
}

const post = <T>(path: string, body: unknown) =>
  send<T>(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export const run = <N extends ActionName>(name: N, input: ActionInput<N>) => post<Json<ActionResult<N>>>(`/api/actions/${name}`, input);

export function upload<T>(path: string, file: File, fields: Record<string, string> = {}): Promise<T> {
  const form = new FormData();
  form.set("file", file);
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return send<T>(path, { method: "POST", body: form });
}

/** The whole page is loaded again on purpose: nothing of the earlier person may stay on the screen. */
export const signIn = (email: string, password: string) => post("/api/session", { email, password }).then(() => window.location.assign("/board"));
export const viewAs = (role: string) => post("/api/session/view-as", { role }).then(() => window.location.assign("/board"));
export const signOut = () => send("/api/session", { method: "DELETE" }).then(() => window.location.assign("/sign-in"));

/** Runs one task at a time, keeps its error for the screen and loads fresh data after success. */
export function useTask() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const start = useCallback(async <T>(task: () => Promise<T>, done?: (result: T) => void): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      const result = await task();
      done?.(result);
      router.refresh();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError("unknown", e instanceof Error ? e.message : "Something went wrong.", null));
      if (e instanceof ApiError && e.code === "changed_by_someone_else") router.refresh();
      return false;
    } finally {
      setBusy(false);
    }
  }, [router]);
  return { busy, error, start, clear: useCallback(() => setError(null), []) };
}
