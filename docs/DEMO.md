# How many visitors the public demo holds

Written by `node scripts/demo-load.mjs` on 2026-12-22. AMD Ryzen 5 5600X 6-Core Processor, Windows_NT 10.0.26300, Node.js v24.20.0. Production build, one process.

Every visitor gets a copy of the demo company: a PostgreSQL schema of its own in one PGlite database. The alternative, one PGlite for each visitor, was measured first and costs about 250 MB of memory each, so only 3 or 4 would fit in 1 GB.

| | Memory of the server | Data folder |
|---|---|---|
| Started, nobody inside | 388 MB | 58 MB |
| 40 visitors inside | 463 MB | 237 MB |
| After all 40 opened five pages, imported the sample and added a job at the same time | 625 MB | 241 MB |
| Highest seen | 625 MB | |

| | |
|---|---|
| First visitor, alone: time until signed in to an own copy | 481 ms |
| 40 visitors, five arriving together: typical, slowest | 1777 ms, 1989 ms |
| Asked to try again because of the queue | 0 |
| Page while all 40 work at once: typical, 95 of 100 | 1210 ms, 3378 ms |
| Uploads asked to wait | 54 |
| Reader of spreadsheets, a separate process that lives for one file: a 100 KB file that unpacks to nearly 40 MB | 295 MB |

One reader runs at a time, so the most the demo needs with this many visitors is the highest figure plus one reader. The limits (40 copies, 2 hours idle, 30 MB for a copy, 800 MB for all of them, PostgreSQL's log cut every 16 MB) are in `src/server/demo.ts`.
