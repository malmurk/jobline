import { notFound } from "next/navigation";
import { NewJob } from "@/views/new-job";
import { load, readSearch, type Search } from "../../../load";

export const metadata = { title: "New job" };

export default async function NewJobPage({ searchParams }: { searchParams: Search }) {
  const { customerId } = await readSearch(searchParams);
  const [staff, customer] = await Promise.all([load("staff.list", {}), customerId ? load("customers.get", { customerId }) : null]);
  if (customerId && !customer) notFound();
  return <><div className="page-head"><h1>New job</h1></div><NewJob staff={staff} customer={customer} /></>;
}
