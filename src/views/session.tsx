"use client";
import { signIn, signOut, useTask, viewAs } from "@/client/api";
import { formText } from "@/client/format";
import { ROLES, type Role } from "@/domain/roles";
import { Field, Problem } from "./parts";

export const ROLE_NAMES: Record<Role, string> = { owner: "Owner", office: "Office", crew: "Crew" };

export function SignInForm() {
  const { busy, error, start } = useTask();
  return (
    <form method="post" onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      void start(() => signIn(formText(form, "email"), String(form.get("password"))));
    }}>
      <Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field>
      <Field label="Password"><input name="password" type="password" autoComplete="current-password" required /></Field>
      <button disabled={busy}>Sign in</button>
      <Problem error={error} />
    </form>
  );
}

/** Demo mode only. No password: the server gives a session as the first person with that role. */
export function ViewAs({ current }: { current?: Role }) {
  const { busy, error, start } = useTask();
  return (
    <section aria-label="Demo: view as">
      View as:{" "}
      {ROLES.map((role) => (
        <button key={role} type="button" disabled={busy} aria-pressed={role === current} onClick={() => void start(() => viewAs(role))}>{ROLE_NAMES[role]}</button>
      ))}
      <Problem error={error} />
    </section>
  );
}

export function SignOutButton() {
  const { busy, start } = useTask();
  return <button type="button" disabled={busy} onClick={() => void start(signOut)}>Sign out</button>;
}
