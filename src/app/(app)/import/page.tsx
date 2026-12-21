import { notFound } from "next/navigation";
import { ImportWizard } from "@/views/import";
import { load } from "../../load";

export const metadata = { title: "Import" };

export default async function ImportPage() {
  const me = await load("me", {});
  if (me.role === "crew") notFound();
  return (
    <>
      <div className="page-head"><h1>Import a spreadsheet</h1></div>
      {me.demo && <p className="sample">No file at hand? Take the messy sample: <a href="/api/sample?type=xlsx" download>XLSX</a> or <a href="/api/sample?type=csv" download>CSV</a>.</p>}
      <ImportWizard currency={me.currency} demo={me.demo} />
    </>
  );
}
