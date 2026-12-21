# How many visitors the public demo holds

Written by `node scripts/demo-load.mjs` on 2026-12-21. AMD Ryzen 5 5600X 6-Core Processor, Windows_NT 10.0.26300, Node.js v24.20.0. Production build, one process.

Every visitor gets a copy of the demo company: a PostgreSQL schema of its own in one PGlite database. The alternative, one PGlite for each visitor, was measured first and costs about 250 MB of memory each, so only 3 or 4 would fit in 1 GB.

| | Memory of the server | Data folder |
|---|---|---|
| Started, nobody inside | 390 MB | 197 MB |
| 30 visitors inside | 420 MB | 328 MB |
| After all 30 opened five pages, imported the sample and added a job at the same time | 568 MB | 331 MB |
| Highest seen | 568 MB | |

| | |
|---|---|
| First visitor, alone: time until signed in to an own copy | 673 ms |
| 30 visitors, five arriving together: typical, slowest | 1596 ms, 1669 ms |
| Asked to try again because of the queue | 0 |
| Page while all 30 work at once: typical, 95 of 100 | 757 ms, 2766 ms |
| Uploads asked to wait | 46 |
| Reader of spreadsheets, a separate process that lives for one file: a 100 KB file that unpacks to nearly 40 MB | 295 MB |

One reader runs at a time, so the most the demo needs with this many visitors is the highest figure plus one reader. The limits (40 copies, 2 hours idle, 800 MB of disk) are in `src/server/demo.ts`.
