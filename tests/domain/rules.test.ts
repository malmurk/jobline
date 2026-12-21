import { describe, expect, it } from "vitest";
import { compareVersions } from "@/domain/conflict";
import { dateIn, makeIsoDate } from "@/domain/dates";
import { ageBucket, balance, openAmounts } from "@/domain/ledger";
import { checkMove, isLate, type MoveFacts } from "@/domain/stages";

const facts = (f: Partial<MoveFacts>): MoveFacts => ({
  role: "office", from: "enquiry", to: "quoted", outcome: null, hasSentQuote: false, hasApprovedQuote: false,
  invoicedCents: 0, agreedCents: 0, paidCents: 0, ...f,
});
const code = (f: Partial<MoveFacts>) => checkMove(facts(f))?.code ?? "ok";

describe("moving a job", () => {
  it("needs an approved quote before production", () => {
    expect(code({ from: "approved", to: "in_production" })).toBe("needs_approved_quote");
    expect(code({ from: "approved", to: "in_production", hasApprovedQuote: true })).toBe("ok");
  });
  it("closes only a settled job, or a lost one without money on it", () => {
    const done = { from: "installed", to: "closed", outcome: "won", hasApprovedQuote: true, agreedCents: 100 } as const;
    expect(code({ ...done, invoicedCents: 50, paidCents: 50 })).toBe("not_fully_invoiced");
    expect(code({ ...done, invoicedCents: 100, paidCents: 50 })).toBe("not_settled");
    expect(code({ ...done, invoicedCents: 100, paidCents: 100 })).toBe("ok");
    expect(code({ from: "quoted", to: "closed", outcome: "lost" })).toBe("ok");
    expect(code({ from: "approved", to: "closed", outcome: "lost", invoicedCents: 1 })).toBe("lost_but_invoiced");
  });
  it("keeps crew inside the workshop stages", () => {
    const crew = { role: "crew", hasApprovedQuote: true, hasSentQuote: true } as const;
    expect(code({ ...crew, from: "in_production", to: "ready" })).toBe("ok");
    expect(code({ ...crew, from: "installed", to: "closed", outcome: "won" })).toBe("stage_not_for_crew");
    expect(code({ ...crew, from: "ready", to: "approved" })).toBe("stage_not_for_crew");
  });
  it("marks unfinished jobs as late the day after the due date", () => {
    expect(isLate("ready", "2026-03-01", "2026-03-01")).toBe(false);
    expect(isLate("ready", "2026-03-01", "2026-03-02")).toBe(true);
    expect(isLate("installed", "2026-03-01", "2026-04-01")).toBe(false);
  });
});

describe("ledger", () => {
  it("keeps owed and ahead balanced", () => {
    expect(balance({ agreedCents: 100, invoicedCents: 60, paidCents: 80 })).toEqual({ owedCents: 0, aheadCents: 20, toInvoiceCents: 40 });
  });
  it("settles the oldest invoice first", () => {
    const open = openAmounts([
      { id: "b", dueDate: "2026-02-01", amountCents: 100 },
      { id: "a", dueDate: "2026-01-01", amountCents: 100 },
    ], 130);
    expect([open.get("a"), open.get("b")]).toEqual([0, 70]);
  });
  it("ages by whole days", () => {
    expect(ageBucket("2026-01-31", "2026-01-31")).toBe("not_due");
    expect(ageBucket("2026-01-01", "2026-01-31")).toBe("d1_30");
    expect(ageBucket("2026-01-01", "2026-02-01")).toBe("d31_60");
  });
});

describe("dates", () => {
  it("rejects days that do not exist and uses the company's day", () => {
    expect(makeIsoDate(2026, 2, 30)).toBeNull();
    expect(dateIn("Europe/Dublin", new Date("2026-07-01T23:30:00Z"))).toBe("2026-07-02");
  });
});

describe("two versions of one job", () => {
  it("lists every differing field and asks only where both changed it", () => {
    const before = { title: "Sign", due: "2026-01-01", address: "A" };
    const result = compareVersions(before, { ...before, title: "Big sign", address: "B" }, { title: "Small sign" });
    expect(result.map((c) => [c.field, c.theirs, c.yours, c.mustChoose])).toEqual([
      ["title", "Big sign", "Small sign", true],
      ["address", "B", "A", false],
    ]);
  });
});
