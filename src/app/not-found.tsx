import Link from "next/link";

export default function NotFound() {
  return <main><h1>Not found</h1><p>There is nothing here, or you do not have access to it.</p><p><Link href="/">Go to the start</Link></p></main>;
}
