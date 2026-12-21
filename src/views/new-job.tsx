"use client";
import { useRouter } from "next/navigation";
import { run, useTask } from "@/client/api";
import { formText } from "@/client/format";
import type { Staff } from "./job";
import { CREW_READS, Field, Problem } from "./parts";

export function NewJob({ staff, customer }: { staff: Staff; customer: { id: string; name: string } | null }) {
  const router = useRouter();
  const { busy, error, start } = useTask();
  return (
    <form className="new-job" onSubmit={(e) => {
      e.preventDefault();
      const form = new FormData(e.currentTarget);
      const t = (name: string) => formText(form, name);
      void start(() => run("jobs.create", {
        ...(customer ? { customerId: customer.id } : { customer: { name: t("name"), contact: t("contact"), email: t("email"), phone: t("phone"), address: t("customerAddress") } }),
        title: t("title"), details: t("details"), address: t("address"), dueOn: t("dueOn") || null, assigneeIds: form.getAll("assigneeIds").map(String),
      }), (r) => router.push(`/jobs/${r.jobId}`));
    }}>
      <div className="panel">
      {customer ? <><h2>Customer</h2><p className="customer">{customer.name}</p></> : (
        <>
          <h2>Customer</h2>
          <div className="grid-form">
          <Field label="Name" hint="A name you already have is used again, not added twice."><input name="name" required maxLength={200} autoComplete="off" /></Field>
          <Field label="Contact"><input name="contact" maxLength={200} /></Field>
          <Field label="Email"><input name="email" type="email" maxLength={200} /></Field>
          <Field label="Phone"><input name="phone" maxLength={60} /></Field>
          <Field label="Address"><input name="customerAddress" maxLength={500} /></Field>
          </div>
        </>
      )}
      </div>
      <div className="panel">
      <h2>The work</h2>
      <div className="grid-form">
      <Field label="Job title" hint={CREW_READS} wide><input name="title" required maxLength={200} /></Field>
      <Field label="Details" hint={CREW_READS} wide><textarea rows={4} name="details" maxLength={5000} /></Field>
      <Field label="Site address, if different"><input name="address" maxLength={500} /></Field>
      <Field label="Due"><input name="dueOn" type="date" /></Field>
      <fieldset className="ticks wide">
        <legend>Assigned to</legend>
        {staff.map((s) => <label key={s.id} className="tick"><input type="checkbox" name="assigneeIds" value={s.id} /> {s.name}</label>)}
      </fieldset>
      <div className="actions wide"><button className="btn main big" disabled={busy}>Create the job</button></div>
      <Problem error={error} />
      </div>
      </div>
    </form>
  );
}
