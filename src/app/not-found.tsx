import Link from "next/link";

export default function NotFound() {
  return (
    <main className="stop">
      <div className="stop-board">
        <h1>Not found</h1>
        <p>There is nothing at this address, or you do not have access to it.</p>
        <Link className="btn main" href="/">Go to the start</Link>
      </div>
    </main>
  );
}
