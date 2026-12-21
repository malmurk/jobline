// Runs on a PostgreSQL server with 24 connections, because PGlite cannot show a race.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { startImport } from "@/server/actions/imports";
import { staffContext } from "@/server/actions";
import { App, codeOf, postgresApp } from "./helpers/app";

let app: App;
beforeAll(async () => { app = await postgresApp(inject("postgresUrl")); });
afterAll(() => app.close());

const rounds = (n: number) => Array.from({ length: n }, (_, i) => i);

describe("invoice numbers", () => {
  it("issues 40 invoices at once without sharing or skipping a number", async () => {
    const ready = await Promise.all(rounds(40).map(() => app.approvedJob()));
    const results = await Promise.all(ready.map(({ jobId }) => codeOf(app.do("office", "invoices.issueDeposit", { jobId }))));
    expect(results).toEqual(rounds(40).map(() => "ok"));
    await app.checkBooks();
  });

  it("gives the number back when issuing fails half way", async () => {
    const { jobId } = await app.approvedJob();
    const before = await app.do("office", "invoices.list", { limit: 1 });
    // The tax-free part of the check on invoices fails after the number was taken.
    await app.db.transaction(async (tx) => {
      const { takeNumbers } = await import("@/server/jobs/store");
      await takeNumbers(tx, "INV-2026");
      throw new Error("the printer is on fire");
    }).catch(() => undefined);
    await app.do("office", "invoices.issueDeposit", { jobId });
    expect((await app.do("office", "invoices.list", { limit: 1 })).total).toBe(before.total + 1);
    await app.checkBooks();
  });

  it("issues one deposit invoice when two people click at once", async () => {
    for (const _ of rounds(10)) {
      const { jobId } = await app.approvedJob();
      const results = await Promise.all([
        codeOf(app.do("office", "invoices.issueDeposit", { jobId })), codeOf(app.do("office2", "invoices.issueDeposit", { jobId })),
      ]);
      expect(results.sort()).toEqual(["deposit_already_issued", "ok"]);
    }
    await app.checkBooks();
  });
});

describe("money on one job", () => {
  it("keeps the books right when a payment and a credit note arrive together", async () => {
    for (const _ of rounds(20)) {
      const { jobId } = await app.approvedJob({ depositBp: 0 });
      const { invoiceId } = await app.do("office", "invoices.issueFinal", { jobId });
      const [payment, credit] = await Promise.all([
        codeOf(app.pay(jobId, 120_00)),
        codeOf(app.do("office2", "invoices.credit", { invoiceId, amountCents: 120_00, reason: "Cancelled", rebill: false })),
      ]);
      expect(credit).toBe("ok");
      const { office } = await app.do("office", "jobs.get", { jobId });
      // Paid first: the customer is ahead by the full amount. Credited first: the payment is refused.
      if (payment === "ok") expect(office!.money).toMatchObject({ invoicedCents: 0, paidCents: 120_00, owedCents: 0, aheadCents: 120_00 });
      else {
        expect(payment).toBe("more_than_owed");
        expect(office!.money).toMatchObject({ invoicedCents: 0, paidCents: 0, owedCents: 0, aheadCents: 0 });
      }
    }
    await app.checkBooks();
  });

  it("takes only one of two payments for the same debt", async () => {
    for (const _ of rounds(10)) {
      const { jobId } = await app.approvedJob({ depositBp: 0 });
      await app.do("office", "invoices.issueFinal", { jobId });
      const results = await Promise.all([codeOf(app.pay(jobId, 120_00)), codeOf(app.pay(jobId, 120_00))]);
      expect(results.sort()).toEqual(["more_than_owed", "ok"]);
    }
    await app.checkBooks();
  });
});

describe("two people, one job", () => {
  it("lets one move win and tells the other where the job went", async () => {
    for (const _ of rounds(20)) {
      const { jobId } = await app.approvedJob();
      const moves = await Promise.allSettled([
        app.do("office", "jobs.move", { jobId, from: "approved", to: "in_production" }),
        app.do("office2", "jobs.move", { jobId, from: "approved", to: "ready" }),
      ]);
      expect(moves.map((m) => m.status).sort()).toEqual(["fulfilled", "rejected"]);
      const { job, timeline } = await app.do("office", "jobs.get", { jobId });
      const lost = moves.find((m) => m.status === "rejected")!;
      expect(lost.reason).toMatchObject({ code: "changed_by_someone_else", details: { stage: job.stage } });
      // enquiry to quoted, quoted to approved, and exactly one of the two moves
      expect(timeline.filter((e) => e.kind === "moved")).toHaveLength(3);
    }
  });

  it("saves one of two edits and gives the other both versions", async () => {
    for (const _ of rounds(20)) {
      const jobId = await app.job();
      const edits = await Promise.allSettled([
        app.do("office", "jobs.update", { jobId, version: 1, changes: { title: "Big sign" } }),
        app.do("office2", "jobs.update", { jobId, version: 1, changes: { title: "Small sign" } }),
      ]);
      expect(edits.map((e) => e.status).sort()).toEqual(["fulfilled", "rejected"]);
      const lost = edits.find((e) => e.status === "rejected")!;
      const { job } = await app.do("office", "jobs.get", { jobId });
      expect(lost.reason.details.fields).toEqual([
        { field: "title", before: "Shop sign", theirs: job.title, yours: job.title === "Big sign" ? "Small sign" : "Big sign", mustChoose: true },
      ]);
    }
  });
});

describe("import", () => {
  it("creates each job once when two people import the same file together", async () => {
    const bytes = new Uint8Array(readFileSync("samples/workshop-jobs.csv"));
    const files = await Promise.all((["office", "office2"] as const).map(async (who) => ({ who, ...(await startImport(await staffContext(app.caller(who)), "jobs.csv", bytes)) })));
    const results = await Promise.all(files.map(({ who, importId, mapping }) =>
      app.do(who, "imports.commit", { importId, mapping, taxBp: 2000, ...(JSON.parse(readFileSync("samples/workshop-jobs.answers.json", "utf8")) as object) })));
    expect(results.map((r) => r.jobs).sort((a, b) => a - b)[0]).toBe(0);
    expect(results[0]!.jobs + results[0]!.alreadyImported).toBe(results[1]!.jobs + results[1]!.alreadyImported);
    await app.checkBooks();
  });
});
