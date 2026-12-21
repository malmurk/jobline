"use client";

export default function Failed({ reset }: { reset: () => void }) {
  return (
    <main className="stop">
      <div className="stop-board">
        <h1>Something went wrong</h1>
        <p>Nothing was saved. Try again in a moment.</p>
        <button type="button" className="btn main" onClick={reset}>Try again</button>
      </div>
    </main>
  );
}
