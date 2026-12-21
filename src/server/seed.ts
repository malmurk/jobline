import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { addDays, dateIn, daysBetween } from "@/domain/dates";
import { customerKey } from "@/domain/import/customers";
import { applyRate, sum } from "@/domain/money";
import { quoteTotals, ratesGross, subtractRates, takeGross, type RateAmount } from "@/domain/quote";
import type { Role } from "@/domain/roles";
import { STAGE_LABELS, STAGES, type Stage } from "@/domain/stages";
import { documentNumber, finalLines, flat, seriesFor } from "./actions/invoices";
import type { Db } from "./db/client";
import { counters, customers, sessions, settings, users, type InvoiceKind } from "./db/schema";
import { insertBundles, insertMany, type JobBundle } from "./jobs/bulk";
import { searchTextFor } from "./jobs/store";

/** Everything below is invented. Numbers come from a fixed sequence, so every seed is the same. */
class Dice {
  constructor(private state: number) {}
  below(max: number): number {
    this.state = (Math.imul(this.state, 1103515245) + 12345) >>> 0;
    return Math.floor((this.state / 2 ** 32) * max);
  }
  between = (min: number, max: number) => min + this.below(max - min + 1);
  chance = (percent: number) => this.below(100) < percent;
  pick = <T>(list: readonly T[]): T => list[this.below(list.length)]!;
}

/** A stable id, so sessions and links survive a demo reset. */
const idFor = (name: string): string => {
  const h = createHash("sha256").update(`jobline:${name}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

const PEOPLE: [string, Role][] = [
  ["Maren Olt", "owner"], ["Tibor Vance", "office"], ["Isla Renn", "office"],
  ["Cormac Dell", "crew"], ["Nadia Prow", "crew"], ["Jonas Fitch", "crew"], ["Petra Lund", "crew"],
];
const PLACES = ["Brindlewick", "Orrinford", "Tamsey", "Quillhaven", "Marrowdale", "Fennick", "Aldermoor", "Withycombe", "Saltmarsh", "Harrowgate",
  "Lindenby", "Cobblestow", "Ravensmere", "Thistledown", "Penwarren", "Oakhollow", "Dunmarrow", "Kestrelby", "Pebbleford", "Wrenfield"];
const TRADES = ["Bakery", "Dental", "Garage", "Gym", "Florist", "Brewery", "Bookshop", "Pharmacy", "Joinery", "Vets", "Cycles", "Opticians",
  "Cafe", "Nursery", "Marina", "Hardware", "Tailors", "Theatre", "Plumbing", "Farm Shop"];
const FIRST = ["Anya", "Bram", "Celia", "Dario", "Edda", "Finn", "Greta", "Hugo", "Ines", "Jory", "Kaia", "Leif", "Mina", "Nils", "Orla", "Pavel"];
const LAST = ["Ashby", "Brandt", "Crane", "Doyle", "Ekman", "Farrow", "Grieve", "Holt", "Imber", "Jarrow", "Keane", "Lorne"];
const WORK: { title: string; items: [string, string, number, number][] }[] = [
  { title: "Shop front fascia", items: [["Aluminium composite fascia panel, 3 mm", "m2", 6400, 145_00], ["Flat cut acrylic letters, 10 mm", "pc", 14_000, 18_50], ["Fitting, two people", "h", 6000, 48_00]] },
  { title: "Van livery", items: [["Cast vinyl graphics, cut and print", "m2", 8200, 62_00], ["Artwork and layout", "h", 3000, 45_00], ["Application in the workshop", "h", 7000, 42_00]] },
  { title: "Window graphics", items: [["Frosted window film, cut to shape", "m2", 4500, 38_75], ["Fitting on site", "h", 2500, 48_00]] },
  { title: "Menu boards", items: [["Printed foam board, A1, matt", "pc", 6000, 24_90], ["Oak hanging rail", "pc", 3000, 31_20]] },
  { title: "Event banners", items: [["PVC banner, hemmed, with eyelets", "m2", 12_500, 16_40], ["Bungee ties", "pack", 4000, 6_95]] },
  { title: "Wayfinding signs", items: [["Engraved wayfinding plate, 300 x 100 mm", "pc", 18_000, 27_30], ["Site survey", "h", 2000, 45_00], ["Fitting on site", "h", 5000, 48_00]] },
  { title: "Illuminated projecting sign", items: [["Projecting sign, LED, 600 mm round", "pc", 1000, 684_00], ["Electrician, first connection", "job", 1000, 165_00], ["Access platform, one day", "day", 1000, 210_00]] },
  { title: "Site hoarding panels", items: [["Dibond hoarding panel, 2440 x 1220 mm", "pc", 22_000, 58_60], ["Fitting, two people", "h", 11_000, 48_00], ["Delivery", "job", 1000, 75_00]] },
];
const NOTES = ["Please ring before coming, the gate is locked until nine.", "Bring the long ladder.", "Colour checked against the old sign.",
  "Customer wants the logo ten millimetres higher.", "Wall is brick behind the cladding, use the long fixings.", "Park at the back, the front is a bus stop."];

export interface SeedSize {
  /** Jobs that are not closed yet. */
  live: number;
  closed: number;
  customers: number;
  /** How far back the oldest job goes. */
  days: number;
}
export const DEMO_SIZE: SeedSize = { live: 60, closed: 340, customers: 90, days: 365 };
export const LARGE_SIZE: SeedSize = { live: 1_500, closed: 18_500, customers: 1_600, days: 1_095 };

interface PlannedInvoice {
  bundle: number;
  kind: InvoiceKind;
  issuedOn: string;
  rates: RateAmount[];
  number: string;
  sequence: number;
}

/** Days late for the first live jobs of a stage: eight late jobs in every sixty, no two alike, at most two in a stage. */
const LATE_BY: Partial<Record<Stage, readonly number[]>> = { enquiry: [2], quoted: [6, 1], approved: [4], in_production: [19, 3], ready: [12, 8] };
const LATE_PER = 60;

const LIVE_STAGES: Stage[] = ["enquiry", "enquiry", "quoted", "quoted", "approved", "in_production", "in_production", "in_production", "ready", "installed", "installed"];

export async function seed(db: Db, size: SeedSize, now: Date): Promise<void> {
  const dice = new Dice(20261221);
  const company = {
    id: 1, companyName: "Fernhollow Sign and Print", companyAddress: "Unit 3, Tannery Yard, Fernhollow", taxNumber: "XX 0000000 (sample)",
    currency: "EUR", timeZone: "Europe/Dublin", defaultTaxBp: 2000, defaultDepositBp: 5000, paymentDays: 14, seededAt: now,
  };
  const today = dateIn(company.timeZone, now);
  const at = (date: string, hour = 10) => new Date(Math.min(Date.parse(`${date}T${String(hour).padStart(2, "0")}:00:00Z`), now.getTime()));

  const staff = PEOPLE.map(([name, role], i) => ({
    id: idFor(`user:${name}`), name, role, email: `${name.split(" ")[0]!.toLowerCase()}@fernhollow.example`, createdAt: new Date(Date.UTC(2020, 0, 1 + i)),
  }));
  const office = staff.filter((s) => s.role !== "crew");
  const crew = staff.filter((s) => s.role === "crew");

  const clients = Array.from({ length: size.customers }, (_, i) => {
    const place = PLACES[i % PLACES.length]!;
    const trade = TRADES[(Math.floor(i / PLACES.length) * 7 + i * 3) % TRADES.length]!;
    const extra = i >= 400 ? ` ${Math.floor(i / 400) + 1}` : "";
    const name = `${place} ${trade}${extra}`;
    const contact = `${dice.pick(FIRST)} ${dice.pick(LAST)}`;
    return {
      id: idFor(`customer:${i}`), name, key: customerKey(name), contact, createdAt: at(addDays(today, -size.days)),
      email: `${contact.split(" ")[0]!.toLowerCase()}@${place.toLowerCase()}-${i}.example`,
      phone: `555 01${String(i % 100).padStart(2, "0")}`, address: `${dice.between(1, 90)} ${dice.pick(["Mill", "Quay", "Station", "Market", "Church"])} Street, ${place}`,
    };
  });
  // Names can repeat in the generator; the unique key decides which ones stay.
  const unique = [...new Map(clients.map((c) => [c.key, c])).values()];

  const total = size.live + size.closed;
  const inStage = new Map<Stage, number>();
  const planned: PlannedInvoice[] = [];
  const plans = Array.from({ length: total }, (_, i) => {
    const isLive = i >= size.closed;
    if (isLive && (i - size.closed) % LATE_PER === 0) inStage.clear();
    const stage: Stage = isLive ? LIVE_STAGES[(i - size.closed) % LIVE_STAGES.length]! : "closed";
    const lost = !isLive && dice.chance(9);
    const usualAge = isLive ? dice.between(stage === "enquiry" ? 0 : 6, stage === "installed" ? 75 : 32) : Math.round(((size.closed - i) / size.closed) * (size.days - 45)) + 40;
    const nth = inStage.get(stage) ?? 0;
    inStage.set(stage, nth + 1);
    const daysLate = isLive ? LATE_BY[stage]?.[nth] : undefined;
    // A late job was promised at least a week after it was ordered.
    const age = daysLate === undefined ? usualAge : Math.max(usualAge, daysLate + 7);
    const orderedOn = addDays(today, -age);
    const dueOn = isLive && stage !== "installed" ? addDays(today, daysLate === undefined ? dice.between(0, 24) : -daysLate) : addDays(orderedOn, dice.between(10, 30));
    const work = dice.pick(WORK);
    const client = dice.pick(unique);
    const roundTo = (milli: number, step: number) => Math.max(step, Math.round(milli / step) * step);
    const items = work.items.map(([description, unit, quantityMilli, price]) => ({
      description, unit, unitPriceCents: price, taxBp: 2000,
      // Pieces and packs are whole; square metres and hours go in halves.
      quantityMilli: unit === "job" || unit === "day" ? quantityMilli : roundTo((quantityMilli * dice.between(50, 180)) / 100, unit === "pc" || unit === "pack" ? 1000 : 500),
    }));
    const discount = dice.chance(20) ? { discountKind: "percent" as const, discountValue: 500 } : { discountKind: "none" as const, discountValue: 0 };
    const depositBp = dice.chance(75) ? 5000 : 0;
    const totals = quoteTotals({ lines: items, ...discount, depositBp });
    const order = STAGES.indexOf(stage);
    const approved = !lost && order >= 2;
    const mine: PlannedInvoice[] = [];
    const plan = (kind: InvoiceKind, date: string, rates: RateAmount[]) => {
      const invoice = { bundle: i, kind, issuedOn: date > today ? today : date, rates, number: "", sequence: 0 };
      mine.push(invoice);
      planned.push(invoice);
    };
    const deposit = totals.depositCents > 0 ? takeGross(totals.rates, totals.depositCents) : [];
    const doneOn = addDays(orderedOn, Math.min(age, dice.between(9, 26)));
    if (approved && deposit.length && (order > 2 || dice.chance(50))) plan("deposit", addDays(orderedOn, 3), deposit);
    if (approved && order >= 5) plan("final", doneOn, subtractRates(totals.rates, mine.flatMap((m) => m.rates)));
    return { stage, lost, orderedOn, dueOn, work, client, items, discount, depositBp, totals, approved, mine, doneOn, isLive, age };
  });

  // Numbers follow the date of issue, one series a year, no gaps.
  planned.sort((a, b) => (a.issuedOn < b.issuedOn ? -1 : a.issuedOn > b.issuedOn ? 1 : a.bundle - b.bundle));
  const last = new Map<string, number>([["JOB", 1000 + total]]);
  for (const p of planned) {
    const series = seriesFor(p.kind, p.issuedOn);
    p.sequence = (last.get(series) ?? 0) + 1;
    last.set(series, p.sequence);
    p.number = documentNumber(series, p.sequence);
  }

  const bundles = plans.map((p, i): JobBundle => {
    const id = idFor(`job:${i}`);
    const number = 1001 + i;
    const by = dice.pick(office);
    const quoteId = idFor(`quote:${i}`);
    const createdAt = at(p.orderedOn, 9);
    const events: JobBundle["events"] = [{ jobId: id, actorName: by.name, kind: "created", officeOnly: false, summary: "Created the job", jobVersion: 1, at: createdAt }];
    const order = STAGES.indexOf(p.stage);
    let version = 1;
    if (p.lost) {
      version = 2;
      events.push({ jobId: id, actorName: by.name, kind: "moved", officeOnly: false, summary: "Moved from Enquiry to Closed as lost", changes: [{ field: "stage", from: "enquiry", to: "closed" }], jobVersion: 2, at: at(addDays(p.orderedOn, 12)) });
    } else {
      const span = Math.max(1, daysBetween(p.orderedOn, p.doneOn));
      for (let s = 1; s <= order; s++) {
        version += 1;
        events.push({
          jobId: id, actorName: s > 3 && s < 6 ? dice.pick(crew).name : by.name, kind: "moved", officeOnly: false,
          summary: `Moved from ${STAGE_LABELS[STAGES[s - 1]!]} to ${STAGE_LABELS[STAGES[s]!]}`, changes: [{ field: "stage", from: STAGES[s - 1], to: STAGES[s] }],
          jobVersion: version, at: at(addDays(p.orderedOn, Math.min(p.age, Math.round((span * s) / 5))), 11),
        });
      }
    }
    const documents: { kind: InvoiceKind; rebill: boolean; number: string; netCents: number }[] = [];
    const payments: JobBundle["payments"] = [];
    const invoices = p.mine.map((m, k) => {
      const netCents = sum(m.rates.map((r) => r.netCents));
      const totalCents = ratesGross(m.rates);
      const lines = m.kind === "final"
        ? finalLines({ items: p.items, totals: p.totals }, documents, m.rates)
        : m.rates.map((r) => flat(`Deposit ${p.depositBp / 100}% for ${p.work.title}`, r.netCents, r.taxBp));
      documents.push({ kind: m.kind, rebill: false, number: m.number, netCents });
      events.push({ jobId: id, actorName: by.name, kind: "invoice", officeOnly: true, summary: `Issued ${m.number}`, at: at(m.issuedOn, 14) });

      const settled = !p.isLive || (m.kind === "deposit" ? dice.chance(85) : dice.chance(35));
      const amountCents = settled ? totalCents : dice.chance(30) ? applyRate(totalCents, 4000) : 0;
      if (amountCents > 0) {
        const wait = dice.between(2, p.isLive ? 12 : 35);
        const paidOn = addDays(m.issuedOn, wait) > today ? today : addDays(m.issuedOn, wait);
        payments.push({
          jobId: id, kind: "payment", amountCents, method: dice.pick(["bank", "bank", "bank", "card", "cash"]), paidOn, reference: m.number,
          requestId: idFor(`payment:${i}:${k}`), recordedByName: by.name, createdAt: at(paidOn, 15),
        });
        events.push({ jobId: id, actorName: by.name, kind: "payment", officeOnly: true, summary: `Recorded a payment for ${m.number}`, at: at(paidOn, 15) });
      }
      return {
        id: idFor(`invoice:${i}:${k}`), jobId: id, customerId: p.client.id, kind: m.kind, number: m.number, series: seriesFor(m.kind, m.issuedOn),
        sequence: m.sequence, quoteId, issuedOn: m.issuedOn, dueOn: addDays(m.issuedOn, company.paymentDays), netCents, taxCents: totalCents - netCents, totalCents,
        rates: m.rates, lines, seller: { name: company.companyName, address: company.companyAddress, taxNumber: company.taxNumber },
        buyer: { name: p.client.name, address: p.client.address, contact: p.client.contact, email: p.client.email },
        jobTitle: p.work.title, issuedByName: by.name, createdAt: at(m.issuedOn, 14),
      };
    });
    events.sort((a, b) => a.at!.getTime() - b.at!.getTime());
    const status = p.lost ? "declined" : p.approved ? "approved" : order === 1 ? "sent" : "draft";
    const hasQuote = order > 0 || dice.chance(40);
    const assigned = order >= 2 && !p.lost ? [dice.pick(crew).id, ...(dice.chance(35) ? [dice.pick(crew).id] : [])] : [];
    // "View as: Crew" is the first of the crew, who should have a real week of work to look at.
    if (p.isLive && order >= 2 && order <= 4 && i % 2 === 0) assigned.push(crew[0]!.id);
    return {
      job: {
        id, number, customerId: p.client.id, title: p.work.title, address: p.client.address, stage: p.stage,
        details: dice.chance(50) ? "Match the colours of the existing sign." : "",
        outcome: p.stage === "closed" ? (p.lost ? "lost" : "won") : null, orderedOn: p.orderedOn, dueOn: p.dueOn, version,
        agreedCents: hasQuote && !p.lost ? p.totals.totalCents : 0, invoicedCents: sum(invoices.map((v) => v.totalCents)), paidCents: sum(payments.map((v) => v.amountCents)),
        searchText: searchTextFor(number, p.work.title, p.client.name), createdAt, updatedAt: events.at(-1)!.at!,
      },
      quotes: hasQuote ? [{
        row: {
          id: quoteId, jobId: id, version: 1, status, ...p.discount, depositBp: p.depositBp, createdAt, totalCents: p.totals.totalCents,
          validUntil: status === "sent" || status === "draft" ? addDays(today, dice.between(5, 30)) : addDays(p.orderedOn, 30),
          message: "Prices include materials. Fitting is on a weekday between eight and four.",
          ...(status === "draft" ? {} : { sentAt: at(addDays(p.orderedOn, 1)) }),
          ...(p.approved || p.lost ? { decidedAt: at(addDays(p.orderedOn, 3)), decidedBy: p.client.contact } : {}),
        },
        items: p.items,
      }] : [],
      invoices, payments, events, assigneeIds: [...new Set(assigned)],
      notes: p.isLive && dice.chance(60) ? [{ jobId: id, authorId: by.id, authorName: by.name, body: dice.pick(NOTES), officeOnly: false, createdAt }] : [],
    };
  });

  await db.transaction(async (tx) => {
    const kept = await tx.select().from(sessions);
    await tx.execute(sql`truncate settings, users, sessions, login_attempts, demo_usage, customers, jobs, job_assignees, notes, files, quotes, quote_items, counters, invoices, payments, events, imports restart identity`);
    await tx.insert(settings).values(company);
    await insertMany(tx, users, staff);
    const ids = new Set(staff.map((s) => s.id));
    await insertMany(tx, sessions, kept.filter((s) => ids.has(s.userId)));
    await insertMany(tx, customers, unique);
    await insertBundles(tx, bundles);
    await insertMany(tx, counters, [...last].map(([series, n]) => ({ series, last: n })));
  });
}
