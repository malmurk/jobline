import { CompanyForm, NewUser, UserRow } from "@/views/people";
import { load } from "../../load";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const [settings, users] = await Promise.all([load("settings.get", {}), load("users.list", {})]);
  return (
    <>
      <div className="page-head"><h1>Settings</h1></div>
      <div className="settings">
      <section className="panel"><h2>Company</h2><CompanyForm settings={settings} /></section>
      <section className="panel"><h2>Accounts</h2><p className="hint">Saving an account signs that person out everywhere.</p>
      <ul className="accounts">{users.map((u) => <UserRow key={u.id} user={u} />)}</ul></section>
      <section className="panel"><h2>New account</h2><NewUser /></section>
      </div>
    </>
  );
}
