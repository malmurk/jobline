import Link from "next/link";
import type { ReactNode } from "react";
import { ROLE_NAMES } from "@/domain/roles";
import { Find, MainNav } from "@/views/frame";
import { SignOutButton, ViewAs } from "@/views/session";
import { load } from "../load";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await load("me", {});
  const crew = me.role === "crew";
  const links: [string, string][] = [
    ["/board", "Board"], ["/jobs", "Jobs"],
    ...(crew ? [] : [["/customers", "Customers"], ["/money", "Money"], ["/import", "Import"]] as [string, string][]),
    ...(me.role === "owner" ? [["/settings", "Settings"]] as [string, string][] : []),
  ];
  return (
    <>
      <a className="skip" href="#content">Skip to the content</a>
      <header className="top">
        <Link href="/board" className="logo" prefetch={false}><span>Jobline</span></Link>
        <MainNav links={links} />
        <Find />
        {!crew && <Link className="btn main new" href="/jobs/new">New job</Link>}
        <p className="me"><span><b>{me.name}</b> <small>{ROLE_NAMES[me.role]}<span className="co">, {me.companyName}</span></small></span> <SignOutButton /></p>
        {me.demo && <ViewAs current={me.role} />}
      </header>
      <main id="content">{children}</main>
    </>
  );
}
