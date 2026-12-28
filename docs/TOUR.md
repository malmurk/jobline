# A tour of Jobline

Start the demo with `npm install` and `npm run demo`, open http://localhost:4310 and pick Owner. The first start builds the app and takes a minute or two. Data is kept in `.data/demo-copies` and is new at every start.

## What to try

1. **Import.** Download the messy sample on the Import page and upload it. It has mixed date formats, `1.200,50` next to `1,200.50`, customers with typos, blank rows and merged status words. Each problem cell is marked. Import the same file again: nothing new appears.
2. **Quote to paid.** Write a quote, open the approval link in a new tab, approve it as the customer, issue the deposit invoice in one click, record a part payment.
3. **Two people, one job.** Open a job in two tabs, change the title in both and save both. The second person sees both versions field by field and chooses.
4. **Crew.** Switch to Crew. There is no price anywhere, in the pages, the API answers, the PDFs or the exports.

The import page with the sample file. Red cells must be fixed, blue ones are worth a look:

![The import page with problem cells marked](screens/import-check-1280.png)

Two people changed the same job. The second one chooses, field by field:

![The dialog with both versions of the job](screens/conflict-1280.png)

## How it looks

The workshop makes signs, so the application is one. Each colour has one meaning on every screen: green is money and the main action, yellow is late, red must be fixed, blue is worth a look. Late is always written in words too. The board fits every live job in its compact view, and each job can be moved by mouse, by keyboard or by touch.

[LIGHTHOUSE.md](LIGHTHOUSE.md) has the Lighthouse figures.
