import Link from "next/link";
import type { ReactNode } from "react";
import { ROLE_NAMES, SignOutButton, ViewAs } from "@/views/session";
import { load } from "../load";

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await load("me", {});
  const links: [string, string][] = [
    ["/board", "Board"], ["/jobs", "Jobs"],
    ...(me.role === "crew" ? [] : [["/customers", "Customers"], ["/money", "Money"], ["/import", "Import"]] as [string, string][]),
    ...(me.role === "owner" ? [["/settings", "Settings"]] as [string, string][] : []),
  ];
  return (
    <>
      <header>
        <p>{me.companyName}</p>
        <nav aria-label="Main">{links.map(([href, name]) => <span key={href}><Link href={href}>{name}</Link> </span>)}</nav>
        <p>{me.name}, {ROLE_NAMES[me.role]} <SignOutButton /></p>
        {me.demo && <><p>Demo with made-up data.</p><ViewAs current={me.role} /></>}
      </header>
      <main>{children}</main>
    </>
  );
}
