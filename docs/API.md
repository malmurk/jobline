# API

Written by `npm run docs:api` from `src/server/actions` and `src/server/http.ts`.

All amounts are whole cents, all rates are basis points (2000 is 20%), quantities are thousandths, dates are `YYYY-MM-DD`.

Requests that change something must send an `Origin` header equal to the address of the application. Errors look like
`{ "error": { "code", "message", "details"? } }`. Any call can answer `401 sign_in`, `403 not_allowed`, `403 other_site`, `404 not_found`, `422 invalid_input`,
`429 busy` (too much heavy work at once) and `500 server_error`. In demo mode also `403 no_copy`, `429 demo_limit`, `429 demo_busy` and `503 demo_full`.
A `Retry-After` header says when it is worth trying again.

## Routes

| Method | Path | Who | What |
|---|---|---|---|
| GET | `/api/health` | public | Answers when the server and the database are up |
| POST | `/api/actions/{name}` | see the list of actions | Runs one action with a JSON body |
| POST | `/api/session` | public | Sign in with { email, password }. Sets the session cookie |
| DELETE | `/api/session` | signed in | Sign out |
| POST | `/api/session/view-as` | public, demo mode only | Demo switcher: { role } gives a session as that role without a password |
| POST | `/api/jobs/{jobId}/files` | owner, office, crew on own jobs | Add a file: form fields file and officeOnly. PDF, PNG, JPEG or WebP, up to 5 MB |
| GET | `/api/files/{fileId}` | owner, office, crew on own jobs | Download a file. Crew cannot get office-only files |
| POST | `/api/imports` | owner, office | Upload a spreadsheet: form field file, XLSX or CSV, up to 5 MB and 5,000 rows. Answers with the columns and a guessed mapping |
| GET | `/api/quotes/{quoteId}/pdf` | owner, office | Quote as PDF |
| GET | `/api/invoices/{invoiceId}/pdf` | owner, office | Invoice or credit note as PDF |
| GET | `/api/jobs/{jobId}/pdf` | owner, office, crew on own jobs | Job sheet for the workshop as PDF, without prices |
| GET | `/api/public/quote-pdf?token=` | public with a valid approval token | The customer's copy of the quote as PDF |
| GET | `/api/sample?type=` | public, demo mode only | The messy spreadsheet that ships with the demo: type=xlsx or type=csv |
| GET | `/api/export?list=` | owner, office; crew only list=jobs, own jobs, no prices | Any list as XLSX: jobs, customers, invoices, payments or money. Jobs also take search, stage, late=true, assigneeId and customerId |

## Actions

Call one with `POST /api/actions/{name}` and a JSON body.

### me

Who is signed in, and the company settings a screen needs.

Who: owner, office, crew. Reads only.

### jobs.board

Jobs grouped by stage: a count and the first cards of each column.

Who: owner, office, crew. Reads only.

| Field | Needed | Value |
|---|---|---|
| `search` | no | text up to 100 |
| `assigneeId` | no | id or null |
| `customerId` | no | id or null |
| `late` | no | boolean |
| `perStage` | no | whole number from 1 to 50 |

### jobs.list

One page of jobs, also used to load more cards of one board column.

Who: owner, office, crew. Reads only.

| Field | Needed | Value |
|---|---|---|
| `search` | no | text up to 100 |
| `assigneeId` | no | id or null |
| `customerId` | no | id or null |
| `late` | no | boolean |
| `stage` | no | "enquiry" or "quoted" or "approved" or "in_production" or "ready" or "installed" or "closed" or null |
| `sort` | no | "due" or "newest" |
| `limit` | no | whole number from 1 to 100 |
| `offset` | no | whole number from 0 to 1000000 |

### jobs.get

Everything on the job page. Crew get the work without quotes, invoices, payments or office notes.

Who: owner, office, crew. Reads only.

Errors: `not_found`.

| Field | Needed | Value |
|---|---|---|
| `jobId` | yes | id |

### jobs.create

New enquiry, for a known customer (customerId) or a new one (customer).

Who: owner, office. Changes data.

Errors: `not_found`.

| Field | Needed | Value |
|---|---|---|
| `customerId` | no | id or null |
| `customer` | no | { name: text up to 200, contact?: text up to 200, email?: "" or text up to 200, phone?: text up to 60, address?: text up to 500 } or null |
| `title` | yes | text up to 200 |
| `details` | no | text up to 5000 |
| `address` | no | text up to 500 |
| `orderedOn` | no | string,null |
| `dueOn` | no | string,null |
| `assigneeIds` | no | list of id |

### jobs.update

Edit a job. `version` is the one the person opened. If the job changed since, nothing is saved and both versions come back field by field.

Who: owner, office. Changes data.

Errors: `not_found`, `changed_by_someone_else`, `already_invoiced`.

| Field | Needed | Value |
|---|---|---|
| `jobId` | yes | id |
| `version` | yes | whole number from 1 |
| `changes` | yes | { title?: text up to 200, details?: text up to 5000, address?: text up to 500, dueOn?: string,null, customerId?: id, assigneeIds?: list of id } |

### jobs.move

Move a job to another stage. `from` is the stage the person saw. If the job is elsewhere by now, the move is refused.

Who: owner, office, crew. Changes data.

Errors: `not_found`, `changed_by_someone_else`, `needs_sent_quote`, `needs_approved_quote`, `already_approved`, `already_invoiced`, `not_installed`, `not_fully_invoiced`, `not_settled`, `lost_but_invoiced`, `stage_not_for_crew`.

| Field | Needed | Value |
|---|---|---|
| `jobId` | yes | id |
| `from` | yes | "enquiry" or "quoted" or "approved" or "in_production" or "ready" or "installed" or "closed" |
| `to` | yes | "enquiry" or "quoted" or "approved" or "in_production" or "ready" or "installed" or "closed" |
| `outcome` | no | "won" or "lost" |

### notes.add

Add a note. Office can keep a note from the crew with officeOnly.

Who: owner, office, crew. Changes data.

Errors: `not_found`.

| Field | Needed | Value |
|---|---|---|
| `jobId` | yes | id |
| `body` | yes | text up to 5000 |
| `officeOnly` | no | boolean |

### files.remove

Remove a file from a job.

Who: owner, office. Changes data.

Errors: `not_found`.

| Field | Needed | Value |
|---|---|---|
| `fileId` | yes | id |

### quotes.create

Start a new quote version: a copy of the latest one, or empty. Returns the open draft if there is one.

Who: owner, office. Changes data.

Errors: `not_found`.

| Field | Needed | Value |
|---|---|---|
| `jobId` | yes | id |

### quotes.save

Save a draft quote. `lockVersion` works like the job version: a second save on an old copy is refused with both versions.

Who: owner, office. Changes data.

Errors: `not_found`, `changed_by_someone_else`, `quote_not_draft`, `amount_too_large`, `quote_date_too_far`.

| Field | Needed | Value |
|---|---|---|
| `quoteId` | yes | id |
| `lockVersion` | yes | whole number from 1 |
| `draft` | yes | { items: list of { description: text up to 500, quantityMilli: whole number from 1 to 1000000000, unit?: text up to 20, unitPriceCents: whole number from 0 to 100000000, taxBp: whole number from 0 to 10000 }, discountKind: "none" or "percent" or "amount", discountValue: whole number from 0 to 1000000000, depositBp: whole number from 0 to 10000, validUntil: text, message?: text up to 2000 } |

### quotes.send

Freeze the draft, retire an earlier sent version, and get the customer's approval link. No mail is sent.

Who: owner, office. Changes data.

Errors: `not_found`, `quote_not_draft`, `quote_empty`, `quote_date_passed`.

| Field | Needed | Value |
|---|---|---|
| `quoteId` | yes | id |

### quotes.link

Get the approval link of a sent quote again.

Who: owner, office. Reads only.

Errors: `not_found`, `quote_not_open`.

| Field | Needed | Value |
|---|---|---|
| `quoteId` | yes | id |

### quotes.recordDecision

Record an answer the customer gave by phone or in person.

Who: owner, office. Changes data.

Errors: `not_found`, `quote_not_open`, `quote_date_passed`.

| Field | Needed | Value |
|---|---|---|
| `quoteId` | yes | id |
| `approve` | yes | boolean |
| `by` | yes | text up to 200 |

### public.quote

The quote behind an approval link, for the customer.

Who: anyone with a valid token. Reads only.

Errors: `link_invalid`, `link_expired`, `not_found`.

| Field | Needed | Value |
|---|---|---|
| `token` | yes | text up to 600 |

### public.decide

The customer approves or declines through the link.

Who: anyone with a valid token. Changes data.

Errors: `link_invalid`, `link_expired`, `not_found`, `quote_not_open`, `quote_date_passed`.

| Field | Needed | Value |
|---|---|---|
| `token` | yes | text up to 600 |
| `approve` | yes | boolean |
| `name` | yes | text up to 200 |

### invoices.issueDeposit

Issue the deposit invoice from the approved quote.

Who: owner, office. Changes data.

Errors: `not_found`, `needs_approved_quote`, `no_deposit`, `deposit_already_issued`, `nothing_to_invoice`.

| Field | Needed | Value |
|---|---|---|
| `jobId` | yes | id |

### invoices.issueFinal

Issue the final invoice: the approved quote minus everything already invoiced.

Who: owner, office. Changes data.

Errors: `not_found`, `needs_approved_quote`, `nothing_to_invoice`.

| Field | Needed | Value |
|---|---|---|
| `jobId` | yes | id |

### invoices.credit

Correct an issued invoice with a credit note, in full or in part. rebill puts the amount back to be invoiced again; otherwise the agreed price goes down.

Who: owner, office. Changes data.

Errors: `not_found`, `not_an_invoice`, `more_than_invoice`.

| Field | Needed | Value |
|---|---|---|
| `invoiceId` | yes | id |
| `amountCents` | no | whole number from 1 to 10000000000 or null |
| `reason` | yes | text up to 500 |
| `rebill` | yes | boolean |

### invoices.list

One page of invoices and credit notes, newest first.

Who: owner, office. Reads only.

| Field | Needed | Value |
|---|---|---|
| `limit` | no | whole number from 1 to 100 |
| `offset` | no | whole number from 0 to 1000000 |

### payments.record

Record money received. More than is owed needs acceptAhead, so an overpayment is a decision and not a typo.

Who: owner, office. Changes data.

Errors: `not_found`, `date_in_future`, `more_than_owed`, `request_reused`.

| Field | Needed | Value |
|---|---|---|
| `jobId` | yes | id |
| `amountCents` | yes | whole number from 1 to 10000000000 |
| `method` | yes | "bank" or "card" or "cash" or "other" |
| `paidOn` | yes | text |
| `reference` | no | text up to 200 |
| `requestId` | yes | id |
| `acceptAhead` | no | boolean |

### payments.refund

Record money given back, up to what the customer is ahead.

Who: owner, office. Changes data.

Errors: `not_found`, `date_in_future`, `more_than_ahead`, `request_reused`.

| Field | Needed | Value |
|---|---|---|
| `jobId` | yes | id |
| `amountCents` | yes | whole number from 1 to 10000000000 |
| `method` | yes | "bank" or "card" or "cash" or "other" |
| `paidOn` | yes | text |
| `reference` | no | text up to 200 |
| `requestId` | yes | id |

### payments.list

One page of payments and refunds, newest first.

Who: owner, office. Reads only.

| Field | Needed | Value |
|---|---|---|
| `limit` | no | whole number from 1 to 100 |
| `offset` | no | whole number from 0 to 1000000 |

### money.overview

The Money screen: invoiced, paid, owed and overdue, by age and by customer.

Who: owner, office. Reads only.

| Field | Needed | Value |
|---|---|---|
| `limit` | no | whole number from 1 to 100 |
| `offset` | no | whole number from 0 to 1000000 |

### customers.list

One page of customers with what each one was invoiced and owes.

Who: owner, office. Reads only.

| Field | Needed | Value |
|---|---|---|
| `limit` | no | whole number from 1 to 100 |
| `offset` | no | whole number from 0 to 1000000 |
| `search` | no | text up to 100 |

### customers.get

One customer by id.

Who: owner, office. Reads only.

Errors: `not_found`.

| Field | Needed | Value |
|---|---|---|
| `customerId` | yes | id |

### customers.update

Edit a customer. Issued invoices keep the name and address they were issued with.

Who: owner, office. Changes data.

Errors: `not_found`, `changed_by_someone_else`, `customer_exists`.

| Field | Needed | Value |
|---|---|---|
| `customerId` | yes | id |
| `version` | yes | whole number from 1 |
| `customer` | yes | { name: text up to 200, contact?: text up to 200, email?: "" or text up to 200, phone?: text up to 60, address?: text up to 500 } |

### imports.preview

Check an uploaded spreadsheet with the chosen columns and fixes. Changes nothing. `issues` marks each problem cell.

Who: owner, office. Reads only.

Errors: `not_found`, `columns_missing`, `busy`.

| Field | Needed | Value |
|---|---|---|
| `mapping` | yes | object |
| `fixes` | no | object |
| `skip` | no | list of whole number from 1 to 100000 |
| `customerChoices` | no | object |
| `taxBp` | yes | whole number from 0 to 10000 |
| `priceIncludesTax` | no | boolean |
| `importId` | yes | id |
| `onlyProblems` | no | boolean |
| `limit` | no | whole number from 1 to 100 |
| `offset` | no | whole number from 0 to 1000000 |

### imports.commit

Import the checked spreadsheet in one transaction: all rows or none. Rows imported before are left alone.

Who: owner, office. Changes data.

Errors: `not_found`, `columns_missing`, `already_committed`, `rows_blocked`, `customers_unanswered`, `demo_limit`, `busy`.

| Field | Needed | Value |
|---|---|---|
| `mapping` | yes | object |
| `fixes` | no | object |
| `skip` | no | list of whole number from 1 to 100000 |
| `customerChoices` | no | object |
| `taxBp` | yes | whole number from 0 to 10000 |
| `priceIncludesTax` | no | boolean |
| `importId` | yes | id |

### staff.list

Names of active staff, to assign a job or filter by person.

Who: owner, office. Reads only.

### users.list

All accounts, active or not.

Who: owner. Reads only.

### users.create

Add an account.

Who: owner. Changes data.

Errors: `email_taken`.

| Field | Needed | Value |
|---|---|---|
| `email` | yes | text up to 200 |
| `name` | yes | text up to 100 |
| `role` | yes | "owner" or "office" or "crew" |
| `password` | yes | text up to 200 |

### users.update

Change a name, role or password, or switch an account off. The person is signed out everywhere.

Who: owner. Changes data.

Errors: `not_found`, `last_owner`.

| Field | Needed | Value |
|---|---|---|
| `userId` | yes | id |
| `name` | no | text up to 100 |
| `role` | no | "owner" or "office" or "crew" |
| `active` | no | boolean |
| `password` | no | text up to 200 |

### settings.get

Company details printed on quotes and invoices, and the defaults for new quotes.

Who: owner. Reads only.

### settings.update

Change company details and defaults. Issued invoices do not change.

Who: owner. Changes data.

| Field | Needed | Value |
|---|---|---|
| `companyName` | yes | text up to 200 |
| `companyAddress` | yes | text up to 500 |
| `taxNumber` | no | text up to 60 |
| `defaultTaxBp` | yes | whole number from 0 to 10000 |
| `defaultDepositBp` | yes | whole number from 0 to 10000 |
| `paymentDays` | yes | whole number from 0 to 365 |
