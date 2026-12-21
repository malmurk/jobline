# Times on 20,000 jobs, PGlite

Written by `npm run perf` on 2026-12-21. AMD Ryzen 5 5600X 6-Core Processor, win32, Node 24.20.0.
Each line is 40 requests, one after another, through the real request handler: session, role check, queries and JSON. Network and page rendering are not in it.
The target is a p95 under 200 ms.

| Screen | p50 ms | p95 ms | Answer KB | |
|---|---|---|---|---|
| Board, all four reads of the page | 59.0 | 81.3 | 95 | ok |
| Board | 19.5 | 22.8 | 89 | ok |
| Board, crew | 22.1 | 25.3 | 53 | ok |
| Board, late only | 11.6 | 13.9 | 59 | ok |
| Board, one person | 21.6 | 25.0 | 71 | ok |
| Board, search | 10.7 | 12.7 | 16 | ok |
| Jobs, first page | 4.7 | 5.4 | 21 | ok |
| Jobs, page 300 | 17.7 | 19.4 | 21 | ok |
| Jobs, closed, page 300 | 25.9 | 27.2 | 22 | ok |
| Jobs, search by number | 3.7 | 3.8 | 0 | ok |
| Jobs, search with 2 letters | 12.9 | 14.4 | 21 | ok |
| Jobs of one customer | 2.5 | 3.3 | 5 | ok |
| Job page | 4.6 | 5.7 | 6 | ok |
| Money | 22.8 | 31.5 | 11 | ok |
| Customers | 4.9 | 5.9 | 13 | ok |
| Customers, search | 5.5 | 6.2 | 13 | ok |
| Invoices | 6.5 | 7.5 | 15 | ok |
| Payments | 5.8 | 6.6 | 14 | ok |
| Export of all jobs | 1563.4 | 1877.6 | 1304 | download, no limit |
| Export of all invoices | 2013.1 | 2211.3 | 1776 | download, no limit |

## Query plans

### One board column

```
Limit  (cost=0.57..104.14 rows=30 width=256) (actual time=0.078..0.301 rows=30.00 loops=1)
  ->  Nested Loop  (cost=0.57..470.09 rows=136 width=256) (actual time=0.074..0.273 rows=30.00 loops=1)
        ->  Index Scan using jobs_stage_due on jobs j  (cost=0.29..250.75 rows=136 width=237) (actual time=0.037..0.088 rows=30.00 loops=1)
              Index Cond: (stage = 'ready'::text)
              Index Searches: 1
        ->  Memoize  (cost=0.29..1.66 rows=1 width=35) (actual time=0.004..0.004 rows=1.00 loops=30)
              Cache Key: j.customer_id
              Cache Mode: logical
              Estimates: capacity=131 distinct keys=131 lookups=136 hit percent=3.68%
              Hits: 0  Misses: 30  Evictions: 0  Overflows: 0  Memory Usage: 4kB
              ->  Index Scan using customers_pkey on customers c  (cost=0.28..1.65 rows=1 width=35) (actual time=0.002..0.002 rows=1.00 loops=30)
                    Index Cond: (id = j.customer_id)
                    Index Searches: 30
Planning Time: 0.311 ms
Execution Time: 0.426 ms
```

### Counts per stage

```
HashAggregate  (cost=918.00..918.07 rows=7 width=15) (actual time=19.358..19.363 rows=7.00 loops=1)
  Group Key: stage
  Batches: 1  Memory Usage: 32kB
  ->  Seq Scan on jobs  (cost=0.00..818.00 rows=20000 width=7) (actual time=0.006..6.781 rows=20000.00 loops=1)
Planning Time: 0.062 ms
Execution Time: 19.392 ms
```

### Late jobs

```
Limit  (cost=0.29..103.87 rows=50 width=20) (actual time=12.986..13.114 rows=50.00 loops=1)
  ->  Index Scan using jobs_due on jobs j  (cost=0.29..2395.21 rows=1156 width=20) (actual time=12.984..13.086 rows=50.00 loops=1)
        Index Cond: (due_on < '2026-12-21'::date)
        Filter: (stage = ANY ('{enquiry,quoted,approved,in_production,ready}'::text[]))
        Rows Removed by Filter: 18678
        Index Searches: 1
Planning Time: 0.181 ms
Execution Time: 13.149 ms
```

### Search

```
Limit  (cost=502.86..502.95 rows=37 width=20) (actual time=1.106..1.144 rows=50.00 loops=1)
  ->  Sort  (cost=502.86..502.95 rows=37 width=20) (actual time=1.105..1.119 rows=50.00 loops=1)
        Sort Key: due_on, id
        Sort Method: top-N heapsort  Memory: 28kB
        ->  Bitmap Heap Scan on jobs j  (cost=383.41..501.90 rows=37 width=20) (actual time=0.862..1.036 rows=123.00 loops=1)
              Recheck Cond: ((search_text ~~ '%van%'::text) AND (search_text ~~ '%brind%'::text))
              Heap Blocks: exact=112
              ->  Bitmap Index Scan on jobs_search  (cost=0.00..383.40 rows=37 width=0) (actual time=0.838..0.838 rows=123.00 loops=1)
                    Index Cond: ((search_text ~~ '%van%'::text) AND (search_text ~~ '%brind%'::text))
                    Index Searches: 1
Planning Time: 0.161 ms
Execution Time: 1.179 ms
```

### Jobs of one crew member

```
Limit  (cost=721.21..721.29 rows=30 width=20) (actual time=5.302..5.327 rows=30.00 loops=1)
  ->  Sort  (cost=721.21..721.31 rows=39 width=20) (actual time=5.301..5.312 rows=30.00 loops=1)
        Sort Key: j.due_on, j.id
        Sort Method: quicksort  Memory: 27kB
        ->  Hash Join  (cost=252.45..720.18 rows=39 width=20) (actual time=4.981..5.279 rows=36.00 loops=1)
              Hash Cond: (a.job_id = j.id)
              ->  Seq Scan on job_assignees a  (cost=0.00..452.76 rows=5701 width=16) (actual time=0.007..3.462 rows=5701.00 loops=1)
                    Filter: (user_id = 'c68a6c8f-cafc-4aaf-80bb-5e1c1d5b704e'::uuid)
                    Rows Removed by Filter: 17080
              ->  Hash  (cost=250.75..250.75 rows=136 width=20) (actual time=0.141..0.142 rows=136.00 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 10kB
                    ->  Index Only Scan using jobs_stage_due on jobs j  (cost=0.29..250.75 rows=136 width=20) (actual time=0.023..0.081 rows=136.00 loops=1)
                          Index Cond: (stage = 'ready'::text)
                          Heap Fetches: 3
                          Index Searches: 1
Planning Time: 0.317 ms
Execution Time: 5.358 ms
```

### Closed jobs, newest first

```
Limit  (cost=0.29..2.23 rows=30 width=20) (actual time=0.391..0.423 rows=30.00 loops=1)
  ->  Index Scan Backward using jobs_number on jobs j  (cost=0.29..1195.29 rows=18500 width=20) (actual time=0.390..0.408 rows=30.00 loops=1)
        Filter: (stage = 'closed'::text)
        Rows Removed by Filter: 1500
        Index Searches: 1
Planning Time: 0.064 ms
Execution Time: 0.442 ms
```

### Who owes

```
Sort  (cost=1220.54..1237.21 rows=6667 width=35) (actual time=1.850..1.922 rows=279.00 loops=1)
  Sort Key: c.name
  Sort Method: quicksort  Memory: 40kB
  ->  Hash Join  (cost=78.21..797.09 rows=6667 width=35) (actual time=1.304..1.631 rows=279.00 loops=1)
        Hash Cond: (j.customer_id = c.id)
        ->  Bitmap Heap Scan on jobs j  (cost=7.21..708.55 rows=6667 width=32) (actual time=0.035..0.157 rows=279.00 loops=1)
              Recheck Cond: (invoiced_cents > paid_cents)
              Heap Blocks: exact=46
              ->  Bitmap Index Scan on jobs_owed  (cost=0.00..5.54 rows=6667 width=0) (actual time=0.024..0.024 rows=279.00 loops=1)
                    Index Searches: 1
        ->  Hash  (cost=51.00..51.00 rows=1600 width=35) (actual time=1.265..1.266 rows=1600.00 loops=1)
              Buckets: 2048  Batches: 1  Memory Usage: 101kB
              ->  Seq Scan on customers c  (cost=0.00..51.00 rows=1600 width=35) (actual time=0.004..0.577 rows=1600.00 loops=1)
Planning Time: 0.225 ms
Execution Time: 2.008 ms
```

### Invoices, newest first

```
Limit  (cost=10.55..29.54 rows=50 width=24) (actual time=0.145..0.199 rows=50.00 loops=1)
  ->  Incremental Sort  (cost=10.55..11565.31 rows=30419 width=24) (actual time=0.144..0.175 rows=50.00 loops=1)
        Sort Key: issued_on DESC, sequence DESC, id DESC
        Presorted Key: issued_on
        Full-sort Groups: 2  Sort Method: quicksort  Average Memory: 28kB  Peak Memory: 28kB
        ->  Index Scan Backward using invoices_issued on invoices  (cost=0.29..10432.46 rows=30419 width=24) (actual time=0.011..0.088 rows=52.00 loops=1)
              Index Searches: 1
Planning Time: 0.056 ms
Execution Time: 0.225 ms
```

### Payments, newest first

```
Limit  (cost=0.29..4.21 rows=50 width=20) (actual time=0.012..0.053 rows=50.00 loops=1)
  ->  Index Only Scan Backward using payments_paid_on on payments  (cost=0.29..2369.54 rows=30215 width=20) (actual time=0.011..0.029 rows=50.00 loops=1)
        Heap Fetches: 0
        Index Searches: 1
Planning Time: 0.051 ms
Execution Time: 0.076 ms
```

### Invoices of one job

```
Bitmap Heap Scan on invoices  (cost=4.30..12.19 rows=2 width=983) (actual time=0.013..0.014 rows=2.00 loops=1)
  Recheck Cond: (job_id = '0b91b7ee-d6bf-4de6-8acc-b214c2f17532'::uuid)
  Heap Blocks: exact=1
  ->  Bitmap Index Scan on invoices_job  (cost=0.00..4.30 rows=2 width=0) (actual time=0.007..0.008 rows=2.00 loops=1)
        Index Cond: (job_id = '0b91b7ee-d6bf-4de6-8acc-b214c2f17532'::uuid)
        Index Searches: 1
Planning Time: 0.051 ms
Execution Time: 0.028 ms
```
