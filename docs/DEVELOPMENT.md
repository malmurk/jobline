# Working on Jobline

## Commands

Node.js 22 or newer.

| Command | What it does |
|---|---|
| `npm run demo` | Builds when needed and starts the demo |
| `npm test` | Unit and integration tests. Starts its own PostgreSQL for the tests that need real concurrency |
| `npm run test:build` | Makes the standalone build next to a planted secret and checks that nothing private is in it |
| `npm run e2e` | The story in a real browser, on its own port and database. Uses the Chrome that is installed |
| `npm run prove` | Takes each protection out of the code in turn and checks that its test fails. Writes `docs/TRAPS.md` |
| `npm run perf` | Fills a database with 20,000 jobs and times the main screens. Writes `docs/PERFORMANCE.md` |
| `node scripts/demo-load.mjs` | Lets 40 visitors into the built demo at once and measures memory and disk. Writes `docs/DEMO.md` |
| `npm run docs:api` | Writes `docs/API.md` from the code |
| `node scripts/shots.mjs` | On a running demo: photographs every screen at 390 and 1280 px into `docs/screens` |
| `node scripts/lighthouse.mjs` | On a running demo: measures six screens. Writes `docs/LIGHTHOUSE.md` |

## Rules it keeps

- Money is whole cents and never a floating point number.
- Tax is rounded once per tax rate, on the discounted total, then shared over the lines. Rounding each line on its own can be some cents off on a long quote.
- The final invoice is the quote minus what was already invoiced, so deposit and final add up to the quote to the cent.
- Invoice numbers have no gaps and no repeats, also when many are issued at once. Issued invoices cannot be changed, not even in the database. A correction is a credit note.
- Totals on a job are worked out again from its documents under a lock, never added up on the side.
- Moving a job to production needs an approved quote.

[TRAPS.md](TRAPS.md) lists the protections, the test for each, and what that test said when the protection was taken out.

## How it is put together

- `src/domain`: the rules, without framework or database. Money, quotes, ledger, stages, conflicts, reading messy cells.
- `src/server`: the database, the actions, the API, PDFs and spreadsheets. `actions/index.ts` is the one way in: role, input, then the action.
- `src/app`: pages. They load data through the same actions and hand it to views.
- `workers`: the reader of uploaded spreadsheets, a process of its own.
- `src/client`: how the browser calls the server. No markup.
- `src/views`: what is on the screen. No fetching rules, no business rules.
- `src/styles`: three plain stylesheets: the shared parts, the board, the other pages.

### Dependencies and why

| Package | Why |
|---|---|
| next, react, react-dom | Pages and routes |
| drizzle-orm | Typed, parameterised SQL and migrations |
| @electric-sql/pglite | PostgreSQL inside the process, so a local run needs no server |
| pg | The same database on a real server |
| zod | Checks every input at the boundary |
| csv-parse, write-excel-file | Reading CSV and writing XLSX. XLSX is read by `workers/sheet.mjs` |
| pdfkit | Quotes, invoices and job sheets |

For development: typescript, tsx, vitest, @playwright/test, drizzle-kit, embedded-postgres, types, and fflate with read-excel-file to make and check spreadsheets in the tests.
