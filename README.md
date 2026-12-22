# Jobline

From enquiry to paid, without the shared spreadsheet.

Jobline is for the owner or office manager of a small trade, service or event company that runs its jobs in one shared file. It takes that file in, messy as it is, and gives back a board of jobs, quotes the customer approves through a link, invoices with nothing retyped, and one screen with what is invoiced, paid and owed.

![The board: money on a green sign, late jobs on a yellow one, and the stages as signposts](docs/screens/board-1280.png)

This is a self-initiated product demo, built with AI coding agents under Catalin Friptu's direction. The company, the customers and all amounts in it are made up.

## Run it

Node.js 22 or newer. No Docker, no database to install, no paid service.

```
npm install
npm run demo
```

Open http://localhost:4310 and pick Owner, Office or Crew. The first start builds the app and takes a minute or two. Data is kept in `.data/demo-copies` and is new at every start.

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

## What to try

1. **Import.** Download the messy sample on the Import page and upload it. It has mixed date formats, `1.200,50` next to `1,200.50`, customers with typos, blank rows and merged status words. Each problem cell is marked. Import the same file again: nothing new appears.
2. **Quote to paid.** Write a quote, open the approval link in a new tab, approve it as the customer, issue the deposit invoice in one click, record a part payment.
3. **Two people, one job.** Open a job in two tabs, change the title in both and save both. The second person sees both versions field by field and chooses.
4. **Crew.** Switch to Crew. There is no price anywhere, in the pages, the API answers, the PDFs or the exports.

## Rules it keeps

- Money is whole cents and never a floating point number.
- Tax is rounded once per tax rate, on the discounted total, then shared over the lines. Rounding each line on its own can be some cents off on a long quote.
- The final invoice is the quote minus what was already invoiced, so deposit and final add up to the quote to the cent.
- Invoice numbers have no gaps and no repeats, also when many are issued at once. Issued invoices cannot be changed, not even in the database. A correction is a credit note.
- Totals on a job are worked out again from its documents under a lock, never added up on the side.
- Moving a job to production needs an approved quote.

`docs/TRAPS.md` lists the protections, the test for each, and what that test said when the protection was taken out.

## Security

- Every action checks the role on the server, and every record is checked too, so a guessed id gives the same "not found" as one that does not exist.
- Sessions are random tokens in an HttpOnly, SameSite cookie, Secure in production. Only a hash is stored. Passwords use scrypt. Sign in stops after 10 tries in 15 minutes from one address and 100 from all together. A browser the person has signed in with before keeps 10 tries of its own, so a stranger who guesses cannot lock the owner out of it.
- Requests that change something must come from the application's own address.
- The Content-Security-Policy allows no script without the nonce of that page, and no inline styles. Next.js puts its page data in script tags; those carry the nonce.
- Files are recognised by their content and always offered as a download. Exports put a quote mark in front of cells that a spreadsheet program could run as a formula.
- Uploaded spreadsheets are read in a separate process with a limit on memory and time. Rows, cells, text and unpacked size are counted while reading; what the file says about itself is not used.
  Files are read one at a time in fair turns, for 4 seconds at most. Previews, imports, exports and PDFs take turns too, so one person's pile does not keep the others waiting.
- Approval links are signed, last a year at most, and end when the job is closed as lost: they show nothing and approve nothing.
- In the public demo every visitor works in a copy of the demo company that nobody else can see, and that is deleted after two hours without use. An approval link opens only in the browser that made it. `docs/DEMO.md` has the measurements. Whoever has no copy can only look: the database itself refuses every change to the original. New copies are limited for each address, with IPv6 counted by its /64 network, and for everybody together. The demo sends no mail, and it refuses to start on a database it did not make.
- `npm audit` on 2026-12-22: 0 vulnerabilities. One override lifts an old esbuild under drizzle-kit.

Known limits: a price typed into a title, a note or a file name can be read by crew, and the fields say so. A visitor who clears cookies gets a new copy of the demo; the number of copies, how fast new ones are made, and the disk space for one and for all of them have limits. Somebody with many networks can still take all 40 places for as long as he keeps using them; the others then see a page that says when to try again. While somebody guesses at an account more than 100 times in 15 minutes, its owner can sign in only with a browser used before. A sent link has no button of its own to take it back: close the job as lost, or send a newer version, which can still be read but not approved.

## Speed

20,000 jobs, 40 requests per screen through the real request handler, PGlite, on the machine named in `docs/PERFORMANCE.md`. Network and page rendering are not included. Run `npm run perf` to repeat it.

| Screen | p50 | p95 |
|---|---|---|
| Board, all four reads of the page | 59 ms | 81 ms |
| Jobs, page 300 | 18 ms | 19 ms |
| Board, search | 11 ms | 13 ms |
| Job page | 5 ms | 6 ms |
| Money | 23 ms | 32 ms |

Exporting all 20,000 jobs to XLSX takes about 2 seconds.

## How it looks

The workshop makes signs, so the application is one. Each colour has one meaning on every screen: green is money and the main action, yellow is late, red must be fixed, blue is worth a look. Late is always written in words too. The board fits every live job in its compact view, and each job can be moved by mouse, by keyboard or by touch.

Pictures of every screen are in `docs/screens`, at 390 and 1280 px. `docs/LIGHTHOUSE.md` has the Lighthouse figures.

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

## Put it on a server

### For a company

Copy the names from `.env.example`. `APP_ORIGIN` and `APP_SECRET` are required, and `DATABASE_URL` for PostgreSQL. The first start creates the owner from `OWNER_EMAIL` and `OWNER_PASSWORD`.

Set `TRUST_PROXY=1` when the proxy in front adds `X-Forwarded-For`. Without it the application cannot tell addresses apart: guesses at passwords are then limited per account only, and the server says so when it starts. A public demo does not start without it. Never set it without such a proxy, because then anyone can invent an address.

Put a proxy with HTTPS in front of it.

### The public demo

These settings are all needed. The server refuses to start when one of the first four is missing.

| Setting | Value |
|---|---|
| `DEMO_MODE` | `1` |
| `APP_ORIGIN` | The address people open, with `https://` and without a path: `https://demo.example.com` |
| `APP_SECRET` | 32 random characters or more, for example from `openssl rand -hex 32`. Keep it the same between starts |
| `TRUST_PROXY` | `1` |
| `DATA_DIR` | A folder of its own, empty at the first start. The Docker image uses `/data`. The database in it is deleted and made again at every start |
| `DATABASE_URL` | Not set. Together with `DEMO_MODE` the server does not start |
| `DEMO_RESET_HOURS` | Can stay out. Hours after which a copy goes once its visitor pauses, 6 by default |

And around it:

- **One proxy with HTTPS, and no other way in.** It must add the address of the visitor at the end of `X-Forwarded-For`; nginx does that with `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. The port of the application must not be reachable from outside, or anybody can invent an address: publish it as `127.0.0.1:4310:4310`. With a CDN in front, let the proxy put the real address of the visitor there, otherwise all visitors behind the CDN count as a few.
- **A limit on requests for each address in the proxy**: 5 a second with a burst of about 20 for everything except `/_next/static/`, and 6 MB for the size of a request. At 20 a second, one address made the board slow for everybody (5 seconds and more); at 5 it stayed near 0.1 s. The burst is not measured.
- **An IPv4 address only, no AAAA record.** Visitors with IPv6 are counted by /64, and one home line can have 256 of those, enough to take every place in the demo.
- **2 GB of memory and 2 GB of disk.** `docs/DEMO.md` has the measurements. The data of all visitors stops at 800 MB, PostgreSQL's log at about 50 MB.
- **One running server for each `DATA_DIR`.** Stop the old one before the new one starts.
- `/api/health` answers 200 as long as the server works, also when the demo is full. A full demo answers `/` and `/sign-in` with 503, a plain page and `Retry-After`, and has room again when visitors leave.

```
docker build -t jobline .
docker run -d --restart unless-stopped --memory 2g -p 127.0.0.1:4310:4310 -v jobline-demo:/data \
  -e DEMO_MODE=1 -e TRUST_PROXY=1 -e APP_ORIGIN=https://demo.example.com -e APP_SECRET=... jobline
```

To try the image on your own computer, `-e DEMO_MODE=1 -e APP_ORIGIN=http://localhost:4310` is enough. There is no limit for each address then, only the ones for everybody together.

## Licence

MIT, see `LICENSE`. The Overpass font in `assets/fonts` and `src/app/fonts` is under the SIL Open Font License, included next to it.
