# Jobline

[![CI](https://github.com/malmurk/jobline/actions/workflows/ci.yml/badge.svg)](https://github.com/malmurk/jobline/actions/workflows/ci.yml)

Jobline takes a small trade, service or event company from enquiry to paid: it reads the shared job spreadsheet and turns it into a board of jobs, quotes the customer approves through a link, and invoices.

![The board: money invoiced, paid and owed, the late jobs, and every job by stage](docs/screens/board-1280.png)

## What is worth a look

1. Invoice numbers have no gaps and no repeats, also when many are issued at once. The counter is raised in the same transaction as the invoice, so a second caller waits and a failure gives the number back.
   Code: [`store.ts`](src/server/jobs/store.ts), `takeNumbers`. Test: [`concurrency.test.ts`](tests/concurrency.test.ts) issues 40 invoices at once on a real PostgreSQL server.
2. When two people edit the same job, the second save is refused. That person sees both versions field by field and chooses, so nobody's work disappears without a word.
   Code: [`conflict.ts`](src/domain/conflict.ts). Test: "saves one of two edits and gives the other both versions" in [`concurrency.test.ts`](tests/concurrency.test.ts).
3. Tax is rounded once per tax rate, on the discounted total, and then shared over the lines. Three lines of 0.33 at 20% carry 0.20 tax, not the 0.21 that rounding each line gives. Money is whole cents everywhere.
   Code: [`quote.ts`](src/domain/quote.ts). Test: [`money.test.ts`](tests/domain/money.test.ts), which also adds up 2,000 random quotes.
4. The tests are tested. A script takes each protection out of the code in turn and checks that its test then fails.
   List: [`mutations.ts`](tests/mutations.ts). Result: [TRAPS.md](docs/TRAPS.md).

## Run it

Node.js 22 or newer. There is no database to install and no paid service.

```
npm install
npm run demo
```

Open http://localhost:4310 and pick Owner, Office or Crew. The first start builds the app and takes a minute or two. [The tour](docs/TOUR.md) has four things to try, starting with the import of a messy spreadsheet.

## Test it

```
npm test          unit and integration tests, with a PostgreSQL server of their own
npm run e2e       the whole story in a real browser, needs Chrome
npm run prove     takes each protection out and checks that its test fails
```

It is written in TypeScript with Next.js, React, Drizzle and PostgreSQL. A local run uses PGlite, which is PostgreSQL inside the process.

## Limits

- It is a demo. The company, the customers and all amounts are made up.
- A price typed into a title, a note or a file name can be read by crew. The fields say so.
- A sent approval link has no button to take it back. Closing the job as lost ends it.
- The speed figures were measured on one computer, without network and page rendering: with 20,000 jobs, 95 of 100 board requests took 81 ms or less.

## More

- [Tour](docs/TOUR.md): what to try, with pictures
- [Development](docs/DEVELOPMENT.md): all commands, the rules it keeps, folders, dependencies and why
- [Security](docs/SECURITY.md) and its known limits
- [Hosting](docs/HOSTING.md): settings for a company and for a public demo
- Measurements: [speed](docs/PERFORMANCE.md), [40 visitors at once](docs/DEMO.md), [Lighthouse](docs/LIGHTHOUSE.md)
- [API](docs/API.md), written from the code

## How it was made

This is a self-initiated product demo with made-up data, not work for a client. I, Cătălin Friptu, designed and directed it. The code was written with AI coding agents (Claude Code).

## Licence

MIT, see [LICENSE](LICENSE). The Overpass font is under the SIL Open Font License, included next to it.
