// Each entry takes one protection out of the code, in memory, and names the test that must then fail.
// `npm run prove` runs them all and writes docs/TRAPS.md. The files on disk are never touched.

export interface Mutation {
  name: string;
  /** What goes wrong without it. */
  trap: string;
  removed: string;
  test: string;
  /** Part of the test title. */
  title: string;
  edits: { file: string; from: string; to: string }[];
}

const one = (file: string, from: string, to: string) => [{ file, from, to }];
const NUMBERS = "Two concurrent invoice issues never share or skip a number";
const CREW = "Crew calling Owner endpoints";
const TOKENS = "Expired and tampered approval tokens";
const IMPORT = "Import with 5,000 rows";
const MOVE = "A job moved by two people at once";

export const mutations: Mutation[] = [
  {
    name: "tax-per-line", trap: "Rounding of tax per line against per total", removed: "Tax is rounded once per rate, not on every line",
    test: "tests/domain/money.test.ts", title: "rounds tax on the total, not line by line",
    edits: one("src/domain/quote.ts", "const taxCents = applyRate(netCents, taxBp);", "const taxCents = sum(members.map((i) => applyRate(taxable[i]!, taxBp)));"),
  },
  {
    name: "final-by-percent", trap: "Deposit plus final equals quote to the cent", removed: "The final invoice is the quote minus what was invoiced, not a rounded percentage",
    test: "tests/flow.test.ts", title: "makes deposit plus final equal the quote",
    edits: [
      { file: "src/server/actions/invoices.ts", from: "const { quote, documents, left } = await billing(tx, job);\n      if (ratesGross(left) <= 0)", to: "const { quote, documents } = await billing(tx, job);\n      const rest = 1 - quote.depositBp / 10_000;\n      const left = quote.totals.rates.map((r) => ({ ...r, netCents: Math.round(r.netCents * rest), taxCents: Math.round(r.taxCents * rest) }));\n      if (false)" },
      { file: "src/server/actions/invoices.ts", from: "if (gap !== 0) throw", to: "if (false) throw" },
    ],
  },
  {
    name: "number-shared", trap: NUMBERS, removed: "The counter is raised in one statement that holds its row",
    test: "tests/concurrency.test.ts", title: "issues 40 invoices at once",
    edits: one("src/server/jobs/store.ts", "const [row] = await tx.insert(counters)", "const [seen] = await tx.select().from(counters).where(eq(counters.series, series));\n  if (seen) {\n    await tx.update(counters).set({ last: seen.last + count }).where(eq(counters.series, series));\n    return seen.last + 1;\n  }\n  const [row] = await tx.insert(counters)"),
  },
  {
    name: "number-skipped", trap: NUMBERS, removed: "The counter lives in the same transaction as the invoice",
    test: "tests/concurrency.test.ts", title: "gives the number back",
    edits: one("src/server/jobs/store.ts", "const [row] = await tx.insert(counters)", "const memory = ((globalThis as { n?: Map<string, number> }).n ??= new Map());\n  const taken = (memory.get(series) ?? 0) + count;\n  memory.set(series, taken);\n  if (count > 0) return taken - count + 1;\n  const [row] = await tx.insert(counters)"),
  },
  {
    name: "job-not-locked-money", trap: "Concurrent payment and credit note", removed: "Every change to a job's money first locks the job row",
    test: "tests/concurrency.test.ts", title: "keeps the books right when a payment and a credit note arrive together",
    edits: one("src/server/jobs/store.ts", `where(eq(jobs.id, jobId)).for("update")`, "where(eq(jobs.id, jobId))"),
  },
  {
    name: "no-role-check", trap: CREW, removed: "The role check in front of every action",
    test: "tests/access.test.ts", title: "crew",
    edits: one("src/server/actions/index.ts", "if (!action.roles.includes(caller.actor.role)) throw", "if (false) throw"),
  },
  {
    name: "guessed-ids", trap: CREW, removed: "Jobs of other people are left out of every query",
    test: "tests/access.test.ts", title: "someone else",
    edits: one("src/server/jobs/store.ts", "if (seesAllJobs(actor.role)) return undefined;", "return undefined;"),
  },
  {
    name: "pdf-for-crew", trap: CREW, removed: "The role check on quote and invoice PDFs",
    test: "tests/access.test.ts", title: "gets no quote or invoice PDF",
    edits: one("src/server/documents/pdf.ts", "if (!seesMoney(context.actor.role)) throw", "if (false) throw"),
  },
  {
    name: "office-file-for-crew", trap: CREW, removed: "Office-only files are hidden from crew",
    test: "tests/access.test.ts", title: "downloads files of the own job",
    edits: one("src/server/documents/files.ts", "seesMoney(actor.role) ? undefined : eq(files.officeOnly, false)", "undefined"),
  },
  {
    name: "price-on-card", trap: CREW, removed: "Crew cards are built without money",
    test: "tests/access.test.ts", title: "never reach crew in an answer",
    edits: one("src/server/jobs/queries.ts", "return seesMoney(actor.role) ? {", "return true ? {"),
  },
  {
    name: "price-on-job", trap: CREW, removed: "The job page leaves out its office part for crew",
    test: "tests/access.test.ts", title: "never reach crew in an answer",
    edits: one("src/server/actions/jobs.ts", "if (!office) return { ...work, office: null };", ""),
  },
  {
    name: "token-unsigned", trap: TOKENS, removed: "The signature check",
    test: "tests/approval.test.ts", title: "is refused after any change to it",
    edits: one("src/server/tokens.ts", "if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid;", ""),
  },
  {
    name: "token-forever", trap: TOKENS, removed: "The expiry check",
    test: "tests/approval.test.ts", title: "stops working after it expires",
    edits: one("src/server/tokens.ts", "if (now.getTime() > e) {", "if (false) {"),
  },
  {
    name: "token-last-day", trap: TOKENS, removed: "The valid until date is checked again on the quote itself",
    test: "tests/approval.test.ts", title: "cannot approve once the last day has passed",
    edits: one("src/server/actions/quotes.ts", `if (quote.validUntil < today) throw new AppError(409`, "if (false) throw new AppError(409"),
  },
  {
    name: "token-reused", trap: TOKENS, removed: "Only a quote that waits for an answer can get one",
    test: "tests/approval.test.ts", title: "an approval link",
    edits: one("src/server/actions/quotes.ts", `if (quote.status !== "sent") {\n      throw new AppError(409, "quote_not_open", quote.status`, `if (false) {\n      throw new AppError(409, "quote_not_open", quote.status`),
  },
  {
    name: "import-one-statement", trap: IMPORT, removed: "Rows are written 1,000 at a time, under PostgreSQL's parameter limit",
    test: "tests/import.test.ts", title: "are checked and imported in one go",
    edits: one("src/server/jobs/bulk.ts", "size = 1000", "size = 1e9"),
  },
  {
    name: "import-no-transaction", trap: IMPORT, removed: "The import is one transaction",
    test: "tests/import.test.ts", title: "leave nothing behind when the last row fails",
    edits: one("src/server/actions/imports.ts", "return db.transaction(async (tx) => {", "return ({ transaction: (run) => run(db) }).transaction(async (tx) => {"),
  },
  {
    name: "import-twice", trap: IMPORT, removed: "Rows imported before are recognised",
    test: "tests/import.test.ts", title: "a second time create nothing",
    edits: one("src/server/actions/imports.ts", "preview.rows.filter((_, i) => !existing.has(keys[i]!))", "preview.rows.map((r) => ({ ...r, occurrence: r.occurrence + Math.floor(Math.random() * 1e9) }))"),
  },
  {
    name: "move-blind", trap: MOVE, removed: "A move says which stage the person saw",
    test: "tests/concurrency.test.ts", title: "lets one move win",
    edits: one("src/server/actions/jobs.ts", "if (job.stage !== input.from) {", "if (false) {"),
  },
  {
    name: "job-not-locked-move", trap: MOVE, removed: "The job row is locked before its stage is read",
    test: "tests/concurrency.test.ts", title: "lets one move win",
    edits: one("src/server/jobs/store.ts", `where(eq(jobs.id, jobId)).for("update")`, "where(eq(jobs.id, jobId))"),
  },
  {
    name: "edit-blind", trap: "Two people edit one job", removed: "The version check on a save",
    test: "tests/concurrency.test.ts", title: "saves one of two edits",
    edits: one("src/server/actions/jobs.ts", "if (job.version !== version) throw", "if (false) throw"),
  },
  {
    name: "other-site", trap: "CSRF protection", removed: "The origin check",
    test: "tests/http.test.ts", title: "must come from our own page",
    edits: one("src/server/http.ts", `if (route.method !== "GET") refuseOtherSites(request, server.config);`, ""),
  },
  {
    name: "cookie-for-scripts", trap: "Session cookies", removed: "HttpOnly on the session cookie",
    test: "tests/http.test.ts", title: "sets a cookie scripts cannot read",
    edits: one("src/server/http.ts", "Path=/; HttpOnly; SameSite=Lax", "Path=/; SameSite=Lax"),
  },
  {
    name: "formula", trap: "Formula injection in exports", removed: "The quote mark in front of cells that look like a formula",
    test: "tests/documents.test.ts", title: "cannot carry a formula",
    edits: one("src/server/documents/sheets.ts", "/^[=+\\-@\\t\\r\\n]/.test(clean) ? `'${clean}` : clean", "clean"),
  },
  {
    name: "any-file", trap: "Upload type limits", removed: "The type is read from the content",
    test: "tests/http.test.ts", title: "are taken by content, not by name",
    edits: one("src/server/documents/files.ts", "const mime = sniffType(input.bytes);", `const mime = sniffType(input.bytes) ?? "text/html";`),
  },
  {
    name: "demo-without-cap", trap: "Demo caps per visitor", removed: "The cap on changes and uploads",
    test: "tests/http.test.ts", title: "caps the",
    edits: one("src/server/actions/index.ts", "if (row!.writes > DEMO_WRITES || row!.uploadBytes > DEMO_BYTES) {", "if (false) {"),
  },
  {
    name: "view-as-everywhere", trap: "Demo switcher in demo mode only", removed: "The demo mode check",
    test: "tests/http.test.ts", title: "has a View as switcher in demo mode only",
    edits: one("src/server/session.ts", `if (!config.demo) throw`, "if (false) throw"),
  },
  {
    name: "guess-passwords", trap: "Login rate limit", removed: "The limit on tries",
    test: "tests/http.test.ts", title: "stops guessing after 10 tries",
    edits: one("src/server/session.ts", "if (row!.n > limit) {", "if (false) {"),
  },
  {
    name: "lock-out-the-owner", trap: "A stranger locks an account", removed: "A browser the person has used before has tries of its own",
    test: "tests/attacks.test.ts", title: "nor without one, in a browser",
    edits: one("src/server/session.ts", "const known = knownDevice(secret, email, input.device);", "const known = null as string | null;"),
  },
  {
    name: "forged-device", trap: "The way around the lock is not a way in", removed: "The signature on the cookie of a known browser",
    test: "tests/attacks.test.ts", title: "nor without one, in a browser",
    edits: one("src/server/session.ts", "deviceSignature(secret, email, name).equals(Buffer.from(signature, \"base64url\")) ?", "signature ?"),
  },
  {
    name: "sheet-in-process-time", trap: "A spreadsheet that never ends", removed: "The time limit of the reader",
    test: "tests/import.test.ts", title: "ends the reader and not the server",
    edits: one("src/server/documents/sheets.ts", "setTimeout(() => child.kill(\"SIGKILL\"), ms)", "setTimeout(() => undefined, ms)"),
  },
  {
    name: "sheet-in-process-memory", trap: "A spreadsheet that fills the memory", removed: "The memory limit of the reader",
    test: "tests/import.test.ts", title: "ends the reader and not the server",
    edits: one("src/server/documents/sheets.ts", "[`--max-old-space-size=${memoryMb}`, path", "[path"),
  },
  {
    name: "names-without-limit", trap: "Names that look alike block the server", removed: "The limit on work for one file, and on the length of a name",
    test: "tests/attacks.test.ts", title: "names that look alike",
    edits: one("src/domain/import/customers.ts", "const WORK = 20_000_000;", "const WORK = 1e15;"),
  },
  {
    name: "demo-on-real-data", trap: "Demo mode on a real database", removed: "The check for the mark the demo leaves",
    test: "tests/attacks.test.ts", title: "refuses to start and deletes nothing",
    edits: one("src/server/demo.ts", "    refuseOthers(folder);\n    startOver", "    startOver"),
  },
  {
    name: "demo-shared", trap: "Demo visitors see each other", removed: "Every request goes to the visitor's own copy",
    test: "tests/attacks.test.ts", title: "never see what another visitor",
    edits: one("src/server/demo.ts", "const schema = newName();\n    await this.fill(schema, this.template.schema);", "const schema = this.template.schema;"),
  },
  {
    name: "demo-schema-leak", trap: "Two copies in one database mix", removed: "Every call names its schema inside its own transaction",
    test: "tests/demo.test.ts", title: "does not mix with another one",
    edits: one("src/server/db/client.ts", "set local search_path to \"${name}\", public`);\n    if (access === \"read only\") await tx.query(\"set transaction read only\");\n    return run(tx);\n  });\n  const view = { transaction: inside, query: (...call: Parameters<PGlite[\"query\"]>) => inside((tx) => tx.query(...call)) };", "set search_path to \"${name}\", public`);\n    return run(tx);\n  });\n  const view = { transaction: inside, query: (...call: Parameters<PGlite[\"query\"]>) => client.query(...call) };"),
  },
  {
    name: "demo-size-of-changes", trap: "Disk filled by large changes", removed: "Changes are counted by their size",
    test: "tests/attacks.test.ts", title: "run out of room",
    edits: one("src/server/actions/index.ts", "await countDemoUse(caller, JSON.stringify(parsed.data).length, quote);", "await countDemoUse(caller, 0, quote);"),
  },
  {
    name: "demo-disk", trap: "Disk filled by all visitors together", removed: "The limit on the database folder",
    test: "tests/demo.test.ts", title: "once the disk space is used up",
    edits: one("src/server/demo.ts", "return (await this.size.bytes) < DEMO.bytes;", "return (await this.size.bytes) < Infinity;"),
  },
  {
    name: "approvals-shared", trap: "Made-up links use up the approvals", removed: "The link is checked before it is counted",
    test: "tests/attacks.test.ts", title: "made-up approval links",
    edits: one("src/server/actions/index.ts", "`quote:${readApprovalToken(caller.config.secret, (parsed.data as { token: string }).token, caller.now)}`", "`unknown`"),
  },
  {
    name: "original-writable", trap: "A stranger changes what every new visitor gets", removed: "PostgreSQL refuses every change to the original",
    test: "tests/hosting.test.ts", title: "cannot be changed by any action or route",
    edits: one("src/server/db/client.ts", "if (access === \"read only\") await tx.query(\"set transaction read only\");", ""),
  },
  {
    name: "log-without-end", trap: "PostgreSQL's log fills the disk", removed: "The log is cut every 16 MB",
    test: "tests/hosting.test.ts", title: "holds a short log",
    edits: one("src/server/demo.ts", "if (Number(rows[0]!.bytes) > DEMO.logBytes) await this.cutLog();", ""),
  },
  {
    name: "clean-up-everything", trap: "Cleaning up fills the log", removed: "Only PostgreSQL's own lists are cleaned up, not the tables of visitors",
    test: "tests/hosting.test.ts", title: "holds a short log",
    edits: one("src/server/demo.ts", "`vacuum ${rows.map(({ name }) => `pg_catalog.\"${name}\"`).join(\", \")}`", "rows.length ? \"vacuum\" : \"\""),
  },
  {
    name: "log-counted", trap: "Ordinary visits fill the demo for good", removed: "The log does not count as data",
    test: "tests/hosting.test.ts", title: "holds a short log",
    edits: one("src/server/demo.ts", "if (e.name === \"pg_wal\") return 0;", ""),
  },
  {
    name: "copy-without-limit", trap: "One visitor fills the demo for all", removed: "The limit on the space of one copy",
    test: "tests/hosting.test.ts", title: "is limited for each copy",
    edits: one("src/server/demo.ts", "if ((await copy.size.bytes) >= most) throw", "if (false) throw"),
  },
  {
    name: "copies-without-pause", trap: "One address opens copies without end", removed: "The limit on new copies for one address",
    test: "tests/hosting.test.ts", title: "are limited for one address by the hour",
    edits: one("src/server/demo.ts", "if (mine) return new AppError", "if (false) return new AppError"),
  },
  {
    name: "copies-in-all", trap: "Many addresses open copies without end", removed: "The limit on new copies for everybody together",
    test: "tests/hosting.test.ts", title: "are limited for everybody together",
    edits: one("src/server/demo.ts", "return all ? full(", "return false ? full("),
  },
  {
    name: "ipv6-one-by-one", trap: "One IPv6 connection takes every place", removed: "IPv6 counts by its /64 network",
    test: "tests/hosting.test.ts", title: "8 places for one IPv6 network",
    edits: one("src/server/visitor.ts", "return `${groups.slice(0, 4).join(\":\")}::/64`;", "return groups.join(\":\");"),
  },
  {
    name: "public-without-proxy", trap: "One person takes every place", removed: "A public demo starts only behind a trusted proxy",
    test: "tests/hosting.test.ts", title: "need a proxy that names the address",
    edits: one("src/server/config.ts", "if (env.DEMO_MODE === \"1\" && env.TRUST_PROXY !== \"1\") {", "if (false) {"),
  },
  {
    name: "turns-first-come", trap: "One visitor's files block the import for all", removed: "Next is whoever was served longest ago",
    test: "tests/hosting.test.ts", title: "pile of slow files",
    edits: one("src/server/limits.ts", "(last(b) < last(a) ? b : a)", "a"),
  },
  {
    name: "turns-without-limit", trap: "One visitor's files block the import for all", removed: "Each visitor and network can have only a few files in line",
    test: "tests/hosting.test.ts", title: "pile of slow files",
    edits: one("src/server/limits.ts", "if (inside.length >= inAll || inside.filter((w) => w.person === who.person).length >= perPerson || inside.filter((w) => w.network === who.network).length >= perNetwork) {", "if (inside.length >= inAll) {"),
  },
  {
    name: "heavy-all-at-once", trap: "Previews, exports and PDFs block the server", removed: "Heavy routes wait for their turn",
    test: "tests/hosting.test.ts", title: "previews, exports and PDFs",
    edits: one("src/server/http.ts", "route.heavy ? turns.heavy", "false ? turns.heavy"),
  },
  {
    name: "error-by-class", trap: "A full demo answers 500", removed: "Errors are recognised by name, across bundles",
    test: "tests/hosting.test.ts", title: "comes from another bundle",
    edits: one("src/server/errors.ts", "error instanceof Error && error.name === \"AppError\"", "error instanceof AppError"),
  },
  {
    name: "mark-too-late", trap: "A first start that was cut off blocks the next", removed: "The mark is written before the database, and every start makes that new",
    test: "tests/hosting.test.ts", title: "is repaired by the next one",
    edits: one("src/server/demo.ts", "    startOver(folder);\n    const client = await startPglite(folder);", "    const client = await startPglite(folder);\n    startOver(folder);"),
  },
  {
    name: "lost-link-approves", trap: "A link that cannot be taken back", removed: "The link of a lost job cannot decide",
    test: "tests/hosting.test.ts", title: "cannot approve or decline",
    edits: one("src/server/actions/quotes.ts", "if (throughLink && job.outcome === \"lost\") throw withdrawn();", ""),
  },
  {
    name: "lost-link", trap: "A link that cannot be taken back", removed: "A job closed as lost ends its links",
    test: "tests/attacks.test.ts", title: "closed as lost shows nothing",
    edits: one("src/server/actions/quotes.ts", "if (row!.outcome === \"lost\") throw withdrawn();", ""),
  },
];

/** Applies the mutation named in MUTATE while Vitest loads the file. */
export function mutate(name: string | undefined) {
  const chosen = name ? mutations.find((m) => m.name === name) : undefined;
  if (name && !chosen) throw new Error(`There is no mutation called ${name}`);
  return {
    name: "remove-a-protection",
    enforce: "pre" as const,
    transform(code: string, id: string) {
      const edits = chosen?.edits.filter((e) => id.replaceAll("\\", "/").split("?")[0]!.endsWith(`/${e.file}`)) ?? [];
      if (edits.length === 0) return undefined;
      let out = code.replaceAll("\r\n", "\n");
      for (const e of edits) {
        if (out.split(e.from).length !== 2) throw new Error(`${chosen!.name}: the text to remove must appear exactly once in ${e.file}`);
        out = out.replace(e.from, () => e.to);
      }
      return { code: out, map: null };
    },
  };
}
