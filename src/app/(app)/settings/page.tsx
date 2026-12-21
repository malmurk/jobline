import { CompanyForm, NewUser, UserRow } from "@/views/people";
import { load } from "../../load";

export const metadata = { title: "Settings" };

export default async function SettingsPage() {
  const [settings, users] = await Promise.all([load("settings.get", {}), load("users.list", {})]);
  return (
    <>
      <h1>Settings</h1>
      <h2>Company</h2>
      <CompanyForm settings={settings} />
      <h2>Accounts</h2>
      <ul>{users.map((u) => <UserRow key={u.id} user={u} />)}</ul>
      <h2>New account</h2>
      <NewUser />
    </>
  );
}
