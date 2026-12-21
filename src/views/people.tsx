"use client";
import Link from "next/link";
import { useState } from "react";
import { ApiError, run, useTask } from "@/client/api";
import { formText, rateToText, textToRate } from "@/client/format";
import { compareVersions } from "@/domain/conflict";
import { formatMoney } from "@/domain/money";
import { ROLES, type Role } from "@/domain/roles";
import type { ActionResult } from "@/server/actions";
import { ConflictTable, type Conflict } from "./conflict";
import { Field, Problem } from "./parts";
import { ROLE_NAMES } from "./session";

type Customer = ActionResult<"customers.list">["customers"][number];
const FIELDS = ["name", "contact", "email", "phone", "address"] as const;
type Values = Record<(typeof FIELDS)[number], string>;
const valuesOf = (c: Values): Values => ({ name: c.name, contact: c.contact, email: c.email, phone: c.phone, address: c.address });

export function CustomerRow({ customer, currency }: { customer: Customer; currency: string }) {
  return (
    <tr>
      <th scope="row"><Link href={`/jobs?customerId=${customer.id}`}>{customer.name}</Link></th>
      <td>{customer.contact}</td><td>{customer.email}</td><td>{customer.phone}</td><td>{customer.jobCount}</td>
      <td>{formatMoney(customer.invoicedCents, currency)}</td><td>{formatMoney(customer.owedCents, currency)}</td>
      <td><Link href={`/jobs/new?customerId=${customer.id}`}>New job</Link><CustomerEditor customer={customer} /></td>
    </tr>
  );
}

function CustomerEditor({ customer }: { customer: Customer }) {
  const { busy, error, start } = useTask();
  /** The copy the person started typing in. Until then the form follows the server. */
  const [opened, setOpened] = useState<Customer | null>(null);
  const [conflict, setConflict] = useState<(Conflict & { version: number; theirs: Values; yours: Values }) | null>(null);
  const base = opened ?? customer;
  const save = (version: number, values: Values) => start(() => run("customers.update", { customerId: customer.id, version, customer: values }).catch((e: unknown) => {
    if (e instanceof ApiError && e.code === "changed_by_someone_else") {
      const d = e.details as { version: number; theirs: Values };
      setConflict({ by: null, version: d.version, theirs: d.theirs, yours: values, fields: compareVersions(valuesOf(base), d.theirs, values) });
    }
    throw e;
  }), () => { setConflict(null); setOpened(null); });

  return (
    <details>
      <summary>Edit {customer.name}</summary>
      {conflict ? (
        <ConflictTable
          key={conflict.version} conflict={conflict} show={(_, v) => String(v ?? "")} busy={busy} onDrop={() => { setConflict(null); setOpened(null); }}
          onSave={(yours) => void save(conflict.version, { ...conflict.theirs, ...Object.fromEntries(yours.map((f) => [f, conflict.yours[f as keyof Values]])) })}
        />
      ) : (
        <form key={base.version} onChange={() => { if (!opened) setOpened(customer); }} onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          void save(base.version, Object.fromEntries(FIELDS.map((f) => [f, formText(form, f)])) as Values);
        }}>
          <Field label="Name"><input name="name" defaultValue={base.name} required maxLength={200} /></Field>
          <Field label="Contact"><input name="contact" defaultValue={base.contact} maxLength={200} /></Field>
          <Field label="Email"><input name="email" type="email" defaultValue={base.email} maxLength={200} /></Field>
          <Field label="Phone"><input name="phone" defaultValue={base.phone} maxLength={60} /></Field>
          <Field label="Address"><input name="address" defaultValue={base.address} maxLength={500} /></Field>
          <button disabled={busy}>Save customer</button>
          <p><small>Invoices already issued keep the old name and address.</small></p>
        </form>
      )}
      <Problem error={error?.code === "changed_by_someone_else" ? null : error} />
    </details>
  );
}

type User = ActionResult<"users.list">[number];
const RoleSelect = ({ value }: { value: Role }) => (
  <select name="role" defaultValue={value}>{ROLES.map((r) => <option key={r} value={r}>{ROLE_NAMES[r]}</option>)}</select>
);

export function NewUser() {
  const { busy, error, start } = useTask();
  return (
    <form onSubmit={(e) => {
      e.preventDefault();
      const element = e.currentTarget;
      const form = new FormData(element);
      void start(() => run("users.create", { email: formText(form, "email"), name: formText(form, "name"), role: formText(form, "role") as Role, password: String(form.get("password")) }), () => element.reset());
    }}>
      <Field label="Name"><input name="name" required maxLength={100} /></Field>
      <Field label="Email"><input name="email" type="email" required maxLength={200} autoComplete="off" /></Field>
      <Field label="Role"><RoleSelect value="crew" /></Field>
      <Field label="First password" hint="10 characters or more."><input name="password" type="password" required minLength={10} maxLength={200} autoComplete="new-password" /></Field>
      <button disabled={busy}>Add account</button>
      <Problem error={error} />
    </form>
  );
}

export function UserRow({ user }: { user: User }) {
  const { busy, error, start } = useTask();
  return (
    <li>
      {user.name}, {user.email}{!user.active && ", switched off"}
      <form key={`${user.role}-${user.active}`} onSubmit={(e) => {
        e.preventDefault();
        const element = e.currentTarget;
        const form = new FormData(element);
        const password = String(form.get("password"));
        void start(() => run("users.update", { userId: user.id, role: formText(form, "role") as Role, active: form.get("active") === "on", ...(password ? { password } : {}) }), () => element.reset());
      }}>
        <label>Role <RoleSelect value={user.role} /></label>{" "}
        <label><input type="checkbox" name="active" defaultChecked={user.active} /> Can sign in</label>{" "}
        <label>New password <input name="password" type="password" minLength={10} maxLength={200} autoComplete="new-password" /></label>{" "}
        <button disabled={busy}>Save {user.name}</button> <small>The person is signed out everywhere.</small>
        <Problem error={error} />
      </form>
    </li>
  );
}

export function CompanyForm({ settings }: { settings: ActionResult<"settings.get"> }) {
  const { busy, error, start } = useTask();
  const [saved, setSaved] = useState(false);
  return (
    <form onChange={() => setSaved(false)} onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const t = (name: string) => formText(form, name);
      void start(async () => run("settings.update", {
        companyName: t("companyName"), companyAddress: t("companyAddress"), taxNumber: t("taxNumber"),
        defaultTaxBp: textToRate(t("tax")), defaultDepositBp: textToRate(t("deposit")), paymentDays: Number(t("paymentDays")),
      }), () => setSaved(true));
    }}>
      <Field label="Company name"><input name="companyName" defaultValue={settings.companyName} required maxLength={200} /></Field>
      <Field label="Address"><input name="companyAddress" defaultValue={settings.companyAddress} required maxLength={500} /></Field>
      <Field label="Tax number"><input name="taxNumber" defaultValue={settings.taxNumber} maxLength={60} /></Field>
      <Field label="Usual tax %"><input name="tax" inputMode="decimal" defaultValue={rateToText(settings.defaultTaxBp)} required /></Field>
      <Field label="Usual deposit %"><input name="deposit" inputMode="decimal" defaultValue={rateToText(settings.defaultDepositBp)} required /></Field>
      <Field label="Days to pay"><input name="paymentDays" type="number" min={0} max={365} defaultValue={settings.paymentDays} required /></Field>
      <button disabled={busy}>Save company</button>
      <p role="status">{saved ? "Saved. Invoices already issued do not change." : ""}</p>
      <Problem error={error} />
    </form>
  );
}
