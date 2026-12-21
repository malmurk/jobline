import { and, asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { customerKey } from "@/domain/import/customers";
import { ROLES } from "@/domain/roles";
import { customers, jobs, sessions, settings, users } from "../db/schema";
import { AppError, notFound } from "../errors";
import { stale } from "../jobs/store";
import { hashPassword } from "../tokens";
import { basisPoints, EVERYONE, line, OFFICE, OWNER, page, required, staff, uuid } from "./define";
import { customerFields } from "./jobs";

export const me = staff({
  summary: "Who is signed in, and the company settings a screen needs",
  roles: EVERYONE, writes: false, errors: [],
  input: z.object({}),
  async run({ actor, settings: s, config, today }) {
    return { id: actor.id, name: actor.name, role: actor.role, companyName: s.companyName, currency: s.currency, timeZone: s.timeZone, today, demo: config.demo };
  },
});

export const listCustomers = staff({
  summary: "One page of customers with what each one was invoiced and owes",
  roles: OFFICE, writes: false, errors: [],
  input: page.extend({ search: line(100).default("") }),
  async run({ db }, { search, limit, offset }) {
    const key = customerKey(search).replace(/[\\%_]/g, "\\$&");
    const where = key ? sql`${customers.key} like ${`%${key}%`}` : undefined;
    const [total] = await db.select({ count: sql`count(*)`.mapWith(Number) }).from(customers).where(where);
    const chosen = db.select({ id: customers.id }).from(customers).where(where).orderBy(asc(customers.name), asc(customers.id)).limit(limit).offset(offset).as("chosen");
    const rows = await db.select({
      id: customers.id, name: customers.name, contact: customers.contact, email: customers.email, phone: customers.phone,
      address: customers.address, version: customers.version, jobCount: sql`count(${jobs.id})`.mapWith(Number),
      invoicedCents: sql`coalesce(sum(${jobs.invoicedCents}), 0)`.mapWith(Number),
      owedCents: sql`coalesce(sum(greatest(${jobs.invoicedCents} - ${jobs.paidCents}, 0)), 0)`.mapWith(Number),
    }).from(chosen).innerJoin(customers, eq(customers.id, chosen.id)).leftJoin(jobs, eq(jobs.customerId, customers.id))
      .groupBy(customers.id).orderBy(asc(customers.name), asc(customers.id));
    return { total: total!.count, customers: rows };
  },
});

export const getCustomer = staff({
  summary: "One customer by id",
  roles: OFFICE, writes: false, errors: ["not_found"],
  input: z.object({ customerId: uuid }),
  async run({ db }, { customerId }) {
    const [row] = await db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.id, customerId));
    if (!row) throw notFound("Customer");
    return row;
  },
});

export const updateCustomer = staff({
  summary: "Edit a customer. Issued invoices keep the name and address they were issued with",
  roles: OFFICE, writes: true, errors: ["not_found", "changed_by_someone_else", "customer_exists"],
  input: z.object({ customerId: uuid, version: z.int().min(1), customer: customerFields }),
  async run({ db }, { customerId, version, customer }) {
    return db.transaction(async (tx) => {
      const [row] = await tx.select().from(customers).where(eq(customers.id, customerId)).for("update");
      if (!row) throw notFound("Customer");
      if (row.version !== version) {
        const { name, contact, email, phone, address } = row;
        throw stale("Someone else changed this customer while you had it open.", { version: row.version, theirs: { name, contact, email, phone, address }, yours: customer });
      }
      const key = customerKey(customer.name);
      const [taken] = await tx.select({ id: customers.id }).from(customers).where(and(eq(customers.key, key), ne(customers.id, customerId)));
      if (taken) throw new AppError(409, "customer_exists", "There is already a customer with this name.");
      await tx.update(customers).set({ ...customer, key, version: version + 1 }).where(eq(customers.id, customerId));
      if (customer.name !== row.name) {
        await tx.update(jobs).set({ searchText: sql`lower(${jobs.number} || ' ' || ${jobs.title} || ' ' || ${customer.name}::text)` })
          .where(eq(jobs.customerId, customerId));
      }
      return { version: version + 1 };
    });
  },
});

export const listStaff = staff({
  summary: "Names of active staff, to assign a job or filter by person",
  roles: OFFICE, writes: false, errors: [],
  input: z.object({}),
  run: ({ db }) => db.select({ id: users.id, name: users.name, role: users.role }).from(users).where(eq(users.active, true)).orderBy(asc(users.name)),
});

export const listUsers = staff({
  summary: "All accounts, active or not",
  roles: OWNER, writes: false, errors: [],
  input: z.object({}),
  run: ({ db }) => db.select({ id: users.id, name: users.name, email: users.email, role: users.role, active: users.active, createdAt: users.createdAt })
    .from(users).orderBy(asc(users.name)),
});

const email = z.email().max(200).transform((e) => e.toLowerCase());
const password = z.string().min(10).max(200);

export const createUser = staff({
  summary: "Add an account",
  roles: OWNER, writes: true, errors: ["email_taken"],
  input: z.object({ email, name: required(100), role: z.enum(ROLES), password }),
  async run({ db, now }, input) {
    const [row] = await db.insert(users).values({
      email: input.email, name: input.name, role: input.role, passwordHash: await hashPassword(input.password), createdAt: now,
    }).onConflictDoNothing().returning({ id: users.id });
    if (!row) throw new AppError(409, "email_taken", "There is already an account with this email.");
    return { userId: row.id };
  },
});

export const updateUser = staff({
  summary: "Change a name, role or password, or switch an account off. The person is signed out everywhere",
  roles: OWNER, writes: true, errors: ["not_found", "last_owner"],
  input: z.object({ userId: uuid, name: required(100).optional(), role: z.enum(ROLES).optional(), active: z.boolean().optional(), password: password.optional() }),
  async run({ db }, { userId, password: secret, ...changes }) {
    const passwordHash = secret ? await hashPassword(secret) : undefined;
    return db.transaction(async (tx) => {
      // All owners are locked, so two owners cannot remove each other at the same moment.
      const owners = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, "owner"), eq(users.active, true))).for("update");
      const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
      if (!user) throw notFound("Account");
      const staysOwner = (changes.role ?? user.role) === "owner" && (changes.active ?? user.active);
      if (!staysOwner && owners.length === 1 && owners[0]!.id === userId) {
        throw new AppError(409, "last_owner", "This is the only owner. Make someone else an owner first.");
      }
      await tx.update(users).set({ ...changes, ...(passwordHash ? { passwordHash } : {}), email: user.email }).where(eq(users.id, userId));
      await tx.delete(sessions).where(eq(sessions.userId, userId));
      return { userId };
    });
  },
});

export const getSettings = staff({
  summary: "Company details printed on quotes and invoices, and the defaults for new quotes",
  roles: OWNER, writes: false, errors: [],
  input: z.object({}),
  run: async ({ settings: s }) => s,
});

export const updateSettings = staff({
  summary: "Change company details and defaults. Issued invoices do not change",
  roles: OWNER, writes: true, errors: [],
  input: z.object({
    companyName: required(200), companyAddress: required(500), taxNumber: line(60).default(""),
    defaultTaxBp: basisPoints, defaultDepositBp: basisPoints, paymentDays: z.int().min(0).max(365),
  }),
  async run({ db }, input) {
    await db.update(settings).set(input).where(eq(settings.id, 1));
    return { saved: true };
  },
});
