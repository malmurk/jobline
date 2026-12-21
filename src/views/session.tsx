"use client";
import { signIn, signOut, useTask, viewAs } from "@/client/api";
import { formText } from "@/client/format";
import { ROLE_NAMES, ROLES, type Role } from "@/domain/roles";
import { Field, Problem } from "./parts";

export function SignInForm() {
  const { busy, error, start } = useTask();
  return (
    <form method="post" className="sign-in" onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      void start(() => signIn(formText(form, "email"), String(form.get("password"))));
    }}>
      <Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field>
      <Field label="Password"><input name="password" type="password" autoComplete="current-password" required /></Field>
      <button className="btn main big" disabled={busy}>Sign in</button>
      <Problem error={error} />
    </form>
  );
}

const SEES: Record<Role, string> = { owner: "Everything, with accounts and settings", office: "Jobs, quotes, invoices and import", crew: "Own jobs, and no prices anywhere" };

/** The demo front door: one board for each role. */
export function PickRole() {
  const { busy, error, start } = useTask();
  return (
    <div className="roles">
      {ROLES.map((role) => (
        <button key={role} type="button" className="post" disabled={busy} onClick={() => void start(() => viewAs(role))}><b>{ROLE_NAMES[role]}</b> <span>{SEES[role]}</span></button>
      ))}
      <Problem error={error} />
    </div>
  );
}

/** Demo mode only. No password: the server gives a session as the first person with that role. */
export function ViewAs({ current }: { current?: Role }) {
  const { busy, error, start } = useTask();
  return (
    <section aria-label="Demo: view as" className="view-as">
      <span>View as</span>
      {ROLES.map((role) => (
        <button key={role} type="button" disabled={busy} aria-pressed={role === current} onClick={() => void start(() => viewAs(role))}>{ROLE_NAMES[role]}</button>
      ))}
      <Problem error={error} />
    </section>
  );
}

export function SignOutButton() {
  const { busy, start } = useTask();
  return <button type="button" className="link" disabled={busy} onClick={() => void start(signOut)}>Sign out</button>;
}
