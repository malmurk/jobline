import type { Role } from "./roles";

export const STAGES = [
  "enquiry", "quoted", "approved", "in_production", "ready", "installed", "closed",
] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  enquiry: "Enquiry",
  quoted: "Quoted",
  approved: "Approved",
  in_production: "In production",
  ready: "Ready",
  installed: "Installed",
  closed: "Closed",
};

export type Outcome = "won" | "lost";

export interface MoveFacts {
  role: Role;
  from: Stage;
  to: Stage;
  outcome: Outcome | null;
  hasSentQuote: boolean;
  hasApprovedQuote: boolean;
  invoicedCents: number;
  agreedCents: number;
  paidCents: number;
}

export interface Refusal {
  code: string;
  message: string;
}

const CREW_STAGES: readonly Stage[] = ["approved", "in_production", "ready", "installed"];
const order = (s: Stage) => STAGES.indexOf(s);
const refuse = (code: string, message: string): Refusal => ({ code, message });

/** Returns null when the move is allowed, otherwise the reason in words a person can act on. */
export function checkMove(f: MoveFacts): Refusal | null {
  if (f.from === f.to) return null;

  if (f.role === "crew") {
    if (!CREW_STAGES.includes(f.from) || !CREW_STAGES.includes(f.to) || f.to === "approved") {
      return refuse("stage_not_for_crew", "Crew can move a job between In production, Ready and Installed.");
    }
  }

  if (f.to === "closed" && f.outcome === "lost") {
    return f.invoicedCents === 0 && f.paidCents === 0
      ? null
      : refuse("lost_but_invoiced", "This job has invoices or payments. Credit or refund them before closing it as lost.");
  }

  if (order(f.to) < order("approved")) {
    if (f.invoicedCents !== 0) {
      return refuse("already_invoiced", "This job is already invoiced, so it cannot go back before Approved.");
    }
    if (f.hasApprovedQuote) {
      return refuse("already_approved", "The quote is approved, so the job cannot go back before Approved. Start a new quote version instead.");
    }
  }
  if (f.to === "quoted" && !f.hasSentQuote) {
    return refuse("needs_sent_quote", "Send a quote before moving this job to Quoted.");
  }
  if (order(f.to) >= order("approved") && !f.hasApprovedQuote) {
    return refuse("needs_approved_quote", `${STAGE_LABELS[f.to]} needs an approved quote.`);
  }
  if (f.to === "closed") {
    if (f.from !== "installed") {
      return refuse("not_installed", "Only an installed job can be closed. To drop a job, close it as lost.");
    }
    if (f.invoicedCents < f.agreedCents) {
      return refuse("not_fully_invoiced", "Issue the final invoice before closing this job.");
    }
    if (f.invoicedCents !== f.paidCents) {
      return refuse("not_settled", "This job still has money owed or to refund.");
    }
  }
  return null;
}

/** A job is late while the work is not finished and the due date has passed. */
export function isLate(stage: Stage, dueDate: string | null, today: string): boolean {
  return dueDate !== null && dueDate < today && order(stage) < order("installed");
}
