# Security

- Every action checks the role on the server, and every record is checked too, so a guessed id gives the same "not found" as one that does not exist.
- Sessions are random tokens in an HttpOnly, SameSite cookie, Secure in production. Only a hash is stored. Passwords use scrypt. Sign in stops after 10 tries in 15 minutes from one address and 100 from all together. A browser the person has signed in with before keeps 10 tries of its own, so a stranger who guesses cannot lock the owner out of it.
- Requests that change something must come from the application's own address.
- The Content-Security-Policy allows no script without the nonce of that page, and no inline styles. Next.js puts its page data in script tags; those carry the nonce.
- Files are recognised by their content and always offered as a download. Exports put a quote mark in front of cells that a spreadsheet program could run as a formula.
- Uploaded spreadsheets are read in a separate process with a limit on memory and time. Rows, cells, text and unpacked size are counted while reading; what the file says about itself is not used.
  Files are read one at a time in fair turns, for 4 seconds at most. Previews, imports, exports and PDFs take turns too, so one person's pile does not keep the others waiting.
- Approval links are signed, last a year at most, and end when the job is closed as lost: they show nothing and approve nothing.
- In the public demo every visitor works in a copy of the demo company that nobody else can see, and that is deleted after two hours without use. An approval link opens only in the browser that made it. [DEMO.md](DEMO.md) has the measurements. Whoever has no copy can only look: the database itself refuses every change to the original. New copies are limited for each address, with IPv6 counted by its /64 network, and for everybody together. The demo sends no mail, and it refuses to start on a database it did not make.
- `npm audit` on 2026-12-22: 0 vulnerabilities. One override lifts an old esbuild under drizzle-kit.

## Known limits

A price typed into a title, a note or a file name can be read by crew, and the fields say so. A visitor who clears cookies gets a new copy of the demo; the number of copies, how fast new ones are made, and the disk space for one and for all of them have limits. Somebody with many networks can still take all 40 places for as long as he keeps using them; the others then see a page that says when to try again. While somebody guesses at an account more than 100 times in 15 minutes, its owner can sign in only with a browser used before. A sent link has no button of its own to take it back: close the job as lost, or send a newer version, which can still be read but not approved.
