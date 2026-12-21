"use client";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { DENSITY_COOKIE } from "./density";

/** A bar along the top edge while the next page is on its way. It waits a moment, so quick pages do not flicker. */
export function Pending() {
  const { pending } = useLinkStatus();
  return pending ? <span className="pending" aria-hidden="true" /> : null;
}

export function MainNav({ links }: { links: [string, string][] }) {
  const path = usePathname();
  return (
    <nav aria-label="Main" className="main-nav">
      {links.map(([href, name]) => (
        <Link key={href} href={href} aria-current={path === href ? "page" : path.startsWith(`${href}/`) ? "true" : undefined}>{name}<Pending /></Link>
      ))}
    </nav>
  );
}

/** The board and the list have their own search, so it is left out there. */
export function Find() {
  const path = usePathname();
  if (path === "/board" || path === "/jobs") return null;
  return <form method="get" action="/jobs" className="find"><input name="search" type="search" aria-label="Find a customer or job" placeholder="Find a customer or job" maxLength={100} /></form>;
}


/** Kept in a cookie, so the server draws the board the right way at once. */
export function DensitySwitch({ compact }: { compact: boolean }) {
  const router = useRouter();
  const choose = (value: "cards" | "compact") => {
    document.cookie = `${DENSITY_COOKIE}=${value}; path=/; max-age=31536000; samesite=lax`;
    router.refresh();
  };
  return (
    <div className="switch" role="group" aria-label="Card size">
      <button type="button" aria-pressed={!compact} onClick={() => choose("cards")}>Cards</button>
      <button type="button" aria-pressed={compact} onClick={() => choose("compact")}>Compact</button>
    </div>
  );
}
