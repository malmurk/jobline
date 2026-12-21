"use client";

export default function Failed({ reset }: { reset: () => void }) {
  return <main><h1>Something went wrong</h1><p>Nothing was saved. Try again in a moment.</p><button type="button" onClick={reset}>Try again</button></main>;
}
