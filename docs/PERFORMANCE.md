# Times on 20,000 jobs, PGlite

Written by `npm run perf` on 2026-12-21. AMD Ryzen 5 5600X 6-Core Processor, win32, Node 24.20.0.
Each line is 40 requests, one after another, through the real request handler: session, role check, queries and JSON. Network and page rendering are not in it.
The target is a p95 under 200 ms.

| Screen | p50 ms | p95 ms | Answer KB | |
|---|---|---|---|---|
| Board | 21.7 | 26.5 | 87 | ok |
| Board, crew | 24.0 | 28.0 | 50 | ok |
| Board, late only | 12.1 | 14.2 | 53 | ok |
| Board, one person | 28.7 | 39.4 | 68 | ok |
| Board, search | 15.5 | 18.5 | 18 | ok |
| Jobs, first page | 5.7 | 8.2 | 22 | ok |
| Jobs, page 300 | 21.8 | 27.0 | 21 | ok |
| Jobs, closed, page 300 | 22.5 | 28.3 | 22 | ok |
| Jobs, search by number | 3.3 | 4.4 | 1 | ok |
| Jobs, search with 2 letters | 12.8 | 16.6 | 21 | ok |
| Jobs of one customer | 4.3 | 4.9 | 6 | ok |
| Job page | 7.0 | 8.0 | 6 | ok |
| Money | 30.0 | 36.7 | 11 | ok |
| Customers | 6.6 | 11.5 | 13 | ok |
| Customers, search | 8.5 | 10.4 | 13 | ok |
| Invoices | 8.7 | 10.9 | 15 | ok |
| Payments | 8.2 | 10.6 | 14 | ok |
| Export of all jobs | 1539.5 | 1909.5 | 1307 | download, no limit |
| Export of all invoices | 1764.6 | 2016.3 | 1794 | download, no limit |

## Query plans

### One board column

```
Limit  (cost=0.57..104.57 rows=30 width=268) (actual time=0.075..0.304 rows=30.00 loops=1)
  ->  Nested Loop  (cost=0.57..472.01 rows=136 width=268) (actual time=0.071..0.276 rows=30.00 loops=1)
        ->  Index Scan using jobs_stage_due on jobs j  (cost=0.29..252.67 rows=136 width=249) (actual time=0.035..0.077 rows=30.00 loops=1)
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
Planning Time: 0.337 ms
Execution Time: 0.414 ms
```

### Counts per stage

```
HashAggregate  (cost=949.00..949.07 rows=7 width=15) (actual time=15.262..15.266 rows=7.00 loops=1)
  Group Key: stage
  Batches: 1  Memory Usage: 32kB
  ->  Seq Scan on jobs  (cost=0.00..849.00 rows=20000 width=7) (actual time=0.007..5.292 rows=20000.00 loops=1)
Planning Time: 0.075 ms
Execution Time: 15.296 ms
```

### Late jobs

```
Limit  (cost=0.29..106.88 rows=50 width=20) (actual time=8.552..8.607 rows=50.00 loops=1)
  ->  Index Scan using jobs_due on jobs j  (cost=0.29..2466.86 rows=1157 width=20) (actual time=8.548..8.586 rows=50.00 loops=1)
        Index Cond: (due_on < '2026-12-21'::date)
        Filter: (stage = ANY ('{enquiry,quoted,approved,in_production,ready}'::text[]))
        Rows Removed by Filter: 18691
        Index Searches: 1
Planning Time: 0.171 ms
Execution Time: 8.636 ms
```

### Search

```
Limit  (cost=507.74..507.83 rows=37 width=20) (actual time=0.771..0.795 rows=50.00 loops=1)
  ->  Sort  (cost=507.74..507.83 rows=37 width=20) (actual time=0.770..0.779 rows=50.00 loops=1)
        Sort Key: due_on, id
        Sort Method: top-N heapsort  Memory: 28kB
        ->  Bitmap Heap Scan on jobs j  (cost=387.66..506.78 rows=37 width=20) (actual time=0.599..0.726 rows=128.00 loops=1)
              Recheck Cond: ((search_text ~~ '%van%'::text) AND (search_text ~~ '%brind%'::text))
              Heap Blocks: exact=115
              ->  Bitmap Index Scan on jobs_search  (cost=0.00..387.65 rows=37 width=0) (actual time=0.579..0.579 rows=128.00 loops=1)
                    Index Cond: ((search_text ~~ '%van%'::text) AND (search_text ~~ '%brind%'::text))
                    Index Searches: 1
Planning Time: 0.142 ms
Execution Time: 0.824 ms
```

### Jobs of one crew member

```
Limit  (cost=715.61..715.69 rows=30 width=20) (actual time=3.601..3.617 rows=30.00 loops=1)
  ->  Sort  (cost=715.61..715.71 rows=39 width=20) (actual time=3.600..3.607 rows=30.00 loops=1)
        Sort Key: j.due_on, j.id
        Sort Method: quicksort  Memory: 28kB
        ->  Hash Join  (cost=254.37..714.58 rows=39 width=20) (actual time=3.399..3.583 rows=43.00 loops=1)
              Hash Cond: (a.job_id = j.id)
              ->  Seq Scan on job_assignees a  (cost=0.00..445.29 rows=5685 width=16) (actual time=0.006..2.391 rows=5685.00 loops=1)
                    Filter: (user_id = 'b9487f48-fa0e-4041-84c4-2028fc0d6c08'::uuid)
                    Rows Removed by Filter: 16738
              ->  Hash  (cost=252.67..252.67 rows=136 width=20) (actual time=0.091..0.091 rows=136.00 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 10kB
                    ->  Index Only Scan using jobs_stage_due on jobs j  (cost=0.29..252.67 rows=136 width=20) (actual time=0.017..0.054 rows=136.00 loops=1)
                          Index Cond: (stage = 'ready'::text)
                          Heap Fetches: 1
                          Index Searches: 1
Planning Time: 0.232 ms
Execution Time: 3.647 ms
```

### Closed jobs, newest first

```
Limit  (cost=0.29..2.28 rows=30 width=20) (actual time=0.242..0.262 rows=30.00 loops=1)
  ->  Index Scan Backward using jobs_number on jobs j  (cost=0.29..1226.29 rows=18500 width=20) (actual time=0.241..0.252 rows=30.00 loops=1)
        Filter: (stage = 'closed'::text)
        Rows Removed by Filter: 1500
        Index Searches: 1
Planning Time: 0.064 ms
Execution Time: 0.278 ms
```

### Who owes

```
Sort  (cost=1251.39..1268.06 rows=6667 width=35) (actual time=1.116..1.155 rows=250.00 loops=1)
  Sort Key: c.name
  Sort Method: quicksort  Memory: 38kB
  ->  Hash Join  (cost=78.06..827.94 rows=6667 width=35) (actual time=0.797..0.989 rows=250.00 loops=1)
        Hash Cond: (j.customer_id = c.id)
        ->  Bitmap Heap Scan on jobs j  (cost=7.06..739.40 rows=6667 width=32) (actual time=0.022..0.099 rows=250.00 loops=1)
              Recheck Cond: (invoiced_cents > paid_cents)
              Heap Blocks: exact=50
              ->  Bitmap Index Scan on jobs_owed  (cost=0.00..5.39 rows=6667 width=0) (actual time=0.013..0.013 rows=250.00 loops=1)
                    Index Searches: 1
        ->  Hash  (cost=51.00..51.00 rows=1600 width=35) (actual time=0.770..0.771 rows=1600.00 loops=1)
              Buckets: 2048  Batches: 1  Memory Usage: 101kB
              ->  Seq Scan on customers c  (cost=0.00..51.00 rows=1600 width=35) (actual time=0.004..0.352 rows=1600.00 loops=1)
Planning Time: 0.169 ms
Execution Time: 1.209 ms
```

### Invoices, newest first

```
Limit  (cost=0.29..17.45 rows=50 width=20) (actual time=0.009..0.037 rows=50.00 loops=1)
  ->  Index Only Scan Backward using invoices_issued on invoices  (cost=0.29..10429.68 rows=30392 width=20) (actual time=0.009..0.021 rows=50.00 loops=1)
        Heap Fetches: 0
        Index Searches: 1
Planning Time: 0.043 ms
Execution Time: 0.054 ms
```

### Payments, newest first

```
Limit  (cost=0.29..4.21 rows=50 width=20) (actual time=0.007..0.040 rows=50.00 loops=1)
  ->  Index Only Scan Backward using payments_paid_on on payments  (cost=0.29..2369.45 rows=30209 width=20) (actual time=0.007..0.024 rows=50.00 loops=1)
        Heap Fetches: 0
        Index Searches: 1
Planning Time: 0.036 ms
Execution Time: 0.056 ms
```

### Invoices of one job

```
Bitmap Heap Scan on invoices  (cost=4.30..12.19 rows=2 width=983) (actual time=0.011..0.012 rows=2.00 loops=1)
  Recheck Cond: (job_id = 'e41512ce-2dde-44c1-8dcb-7c13856aa9ba'::uuid)
  Heap Blocks: exact=1
  ->  Bitmap Index Scan on invoices_job  (cost=0.00..4.30 rows=2 width=0) (actual time=0.006..0.007 rows=2.00 loops=1)
        Index Cond: (job_id = 'e41512ce-2dde-44c1-8dcb-7c13856aa9ba'::uuid)
        Index Searches: 1
Planning Time: 0.041 ms
Execution Time: 0.023 ms
```
