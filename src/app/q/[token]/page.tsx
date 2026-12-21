import { call } from "@/server/actions";
import { AppError } from "@/server/errors";
import { PublicQuote } from "@/views/public-quote";
import { caller } from "../../load";

export const metadata = { title: "Quote", robots: { index: false, follow: false } };

export default async function QuotePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  try {
    const view = await call(await caller(), "public.quote", { token });
    return <PublicQuote view={view} token={token} currency={view.company.currency} />;
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const message = error.status === 403 ? error.message : "This link is not valid. Ask for a new one.";
    return <main className="stop"><div className="stop-board"><h1>This link does not open a quote</h1><p>{message}</p></div></main>;
  }
}
