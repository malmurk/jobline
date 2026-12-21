import { Files, Items, JobEditor, JobHeader, Notes, Route, Timeline } from "@/views/job";
import { Invoices, JobMoney, Payments } from "@/views/job-money";
import { Quotes } from "@/views/quote";
import { load } from "../../../load";

export const metadata = { title: "Job" };

export default async function JobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [me, view] = await Promise.all([load("me", {}), load("jobs.get", { jobId: id })]);
  const { office } = view;
  const staff = office ? await load("staff.list", {}) : [];
  const money = office && { jobId: id, office, currency: me.currency, today: me.today };
  return (
    <>
      <Route stage={view.job.stage} outcome={view.job.outcome} />
      <div className="job-top"><JobHeader view={view} me={me} />{office && <JobMoney office={office} currency={me.currency} />}</div>
      <div className="job-cols">
      <div>
      {!office && <Items items={view.items} />}
      {office && money && (
        <>
          <Quotes jobId={id} quotes={office.quotes} currency={me.currency} defaultTaxBp={office.defaultTaxBp} />
          <Invoices {...money} />
          <Payments {...money} />
        </>
      )}
      <Timeline view={view} me={me} />
      </div>
      <div>
      {office && <JobEditor view={view} staff={staff} />}
      <Notes view={view} me={me} />
      <Files view={view} me={me} />
      </div>
      </div>
    </>
  );
}
