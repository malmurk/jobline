# Times on 20,000 jobs, PGlite

Written by `npm run perf` on 2026-12-21. AMD Ryzen 5 5600X 6-Core Processor, win32, Node 24.20.0.
Each line is 40 requests, one after another, through the real request handler: session, role check, queries and JSON. Network and page rendering are not in it.
The target is a p95 under 200 ms.

| Screen | p50 ms | p95 ms | Answer KB | |
|---|---|---|---|---|
| Board, all four reads of the page | 69.0 | 82.8 | 93 | ok |
| Board | 25.4 | 31.1 | 89 | ok |
| Board, crew | 31.4 | 36.8 | 53 | ok |
| Board, late only | 16.5 | 18.7 | 55 | ok |
| Board, one person | 31.7 | 36.6 | 70 | ok |
| Board, search | 14.5 | 18.3 | 18 | ok |
| Jobs, first page | 6.8 | 8.0 | 22 | ok |
| Jobs, page 300 | 23.5 | 33.9 | 21 | ok |
| Jobs, closed, page 300 | 18.3 | 24.9 | 22 | ok |
| Jobs, search by number | 3.5 | 4.3 | 1 | ok |
| Jobs, search with 2 letters | 9.7 | 13.9 | 21 | ok |
| Jobs of one customer | 3.0 | 4.0 | 6 | ok |
| Job page | 4.8 | 7.2 | 6 | ok |
| Money | 21.7 | 29.5 | 11 | ok |
| Customers | 3.5 | 6.0 | 13 | ok |
| Customers, search | 5.9 | 6.7 | 13 | ok |
| Invoices | 4.7 | 7.9 | 15 | ok |
| Payments | 6.3 | 7.4 | 14 | ok |
| Export of all jobs | 1901.9 | 2060.7 | 1304 | download, no limit |
| Export of all invoices | 1925.1 | 2279.7 | 1776 | download, no limit |

## Query plans

### One board column

```
Limit  (cost=0.57..104.14 rows=30 width=256) (actual time=0.127..0.444 rows=30.00 loops=1)
  ->  Nested Loop  (cost=0.57..470.08 rows=136 width=256) (actual time=0.118..0.402 rows=30.00 loops=1)
        ->  Index Scan using jobs_stage_due on jobs j  (cost=0.29..250.75 rows=136 width=237) (actual time=0.058..0.129 rows=30.00 loops=1)
              Index Cond: (stage = 'ready'::text)
              Index Searches: 1
        ->  Memoize  (cost=0.29..1.66 rows=1 width=35) (actual time=0.006..0.006 rows=1.00 loops=30)
              Cache Key: j.customer_id
              Cache Mode: logical
              Estimates: capacity=131 distinct keys=131 lookups=136 hit percent=3.68%
              Hits: 0  Misses: 30  Evictions: 0  Overflows: 0  Memory Usage: 4kB
              ->  Index Scan using customers_pkey on customers c  (cost=0.28..1.65 rows=1 width=35) (actual time=0.003..0.003 rows=1.00 loops=30)
                    Index Cond: (id = j.customer_id)
                    Index Searches: 30
Planning Time: 0.449 ms
Execution Time: 0.629 ms
```

### Counts per stage

```
HashAggregate  (cost=919.00..919.07 rows=7 width=15) (actual time=19.722..19.726 rows=7.00 loops=1)
  Group Key: stage
  Batches: 1  Memory Usage: 32kB
  ->  Seq Scan on jobs  (cost=0.00..819.00 rows=20000 width=7) (actual time=0.011..6.839 rows=20000.00 loops=1)
Planning Time: 0.105 ms
Execution Time: 19.767 ms
```

### Late jobs

```
Limit  (cost=0.29..103.93 rows=50 width=20) (actual time=11.351..11.476 rows=50.00 loops=1)
  ->  Index Scan using jobs_due on jobs j  (cost=0.29..2398.54 rows=1157 width=20) (actual time=11.346..11.427 rows=50.00 loops=1)
        Index Cond: (due_on < '2026-12-21'::date)
        Filter: (stage = ANY ('{enquiry,quoted,approved,in_production,ready}'::text[]))
        Rows Removed by Filter: 18691
        Index Searches: 1
Planning Time: 0.155 ms
Execution Time: 11.519 ms
```

### Search

```
Limit  (cost=507.13..507.22 rows=37 width=20) (actual time=1.097..1.121 rows=50.00 loops=1)
  ->  Sort  (cost=507.13..507.22 rows=37 width=20) (actual time=1.095..1.104 rows=50.00 loops=1)
        Sort Key: due_on, id
        Sort Method: top-N heapsort  Memory: 28kB
        ->  Bitmap Heap Scan on jobs j  (cost=387.66..506.17 rows=37 width=20) (actual time=0.818..1.019 rows=128.00 loops=1)
              Recheck Cond: ((search_text ~~ '%van%'::text) AND (search_text ~~ '%brind%'::text))
              Heap Blocks: exact=116
              ->  Bitmap Index Scan on jobs_search  (cost=0.00..387.65 rows=37 width=0) (actual time=0.791..0.791 rows=128.00 loops=1)
                    Index Cond: ((search_text ~~ '%van%'::text) AND (search_text ~~ '%brind%'::text))
                    Index Searches: 1
Planning Time: 0.197 ms
Execution Time: 1.153 ms
```

### Jobs of one crew member

```
Limit  (cost=719.10..719.17 rows=30 width=20) (actual time=5.337..5.364 rows=30.00 loops=1)
  ->  Sort  (cost=719.10..719.20 rows=40 width=20) (actual time=5.336..5.347 rows=30.00 loops=1)
        Sort Key: j.due_on, j.id
        Sort Method: top-N heapsort  Memory: 28kB
        ->  Hash Join  (cost=252.45..718.03 rows=40 width=20) (actual time=4.740..5.272 rows=94.00 loops=1)
              Hash Cond: (a.job_id = j.id)
              ->  Seq Scan on job_assignees a  (cost=0.00..450.07 rows=5908 width=16) (actual time=0.009..3.414 rows=5908.00 loops=1)
                    Filter: (user_id = 'b9487f48-fa0e-4041-84c4-2028fc0d6c08'::uuid)
                    Rows Removed by Filter: 16738
              ->  Hash  (cost=250.75..250.75 rows=136 width=20) (actual time=0.098..0.099 rows=136.00 loops=1)
                    Buckets: 1024  Batches: 1  Memory Usage: 10kB
                    ->  Index Only Scan using jobs_stage_due on jobs j  (cost=0.29..250.75 rows=136 width=20) (actual time=0.026..0.061 rows=136.00 loops=1)
                          Index Cond: (stage = 'ready'::text)
                          Heap Fetches: 0
                          Index Searches: 1
Planning Time: 0.368 ms
Execution Time: 5.403 ms
```

### Closed jobs, newest first

```
Limit  (cost=0.29..2.23 rows=30 width=20) (actual time=0.425..0.466 rows=30.00 loops=1)
  ->  Index Scan Backward using jobs_number on jobs j  (cost=0.29..1196.29 rows=18500 width=20) (actual time=0.423..0.447 rows=30.00 loops=1)
        Filter: (stage = 'closed'::text)
        Rows Removed by Filter: 1500
        Index Searches: 1
Planning Time: 0.072 ms
Execution Time: 0.487 ms
```

### Who owes

```
Sort  (cost=1221.39..1238.06 rows=6667 width=35) (actual time=2.239..2.309 rows=250.00 loops=1)
  Sort Key: c.name
  Sort Method: quicksort  Memory: 38kB
  ->  Hash Join  (cost=78.06..797.94 rows=6667 width=35) (actual time=1.670..2.023 rows=250.00 loops=1)
        Hash Cond: (j.customer_id = c.id)
        ->  Bitmap Heap Scan on jobs j  (cost=7.06..709.40 rows=6667 width=32) (actual time=0.034..0.167 rows=250.00 loops=1)
              Recheck Cond: (invoiced_cents > paid_cents)
              Heap Blocks: exact=46
              ->  Bitmap Index Scan on jobs_owed  (cost=0.00..5.39 rows=6667 width=0) (actual time=0.022..0.022 rows=250.00 loops=1)
                    Index Searches: 1
        ->  Hash  (cost=51.00..51.00 rows=1600 width=35) (actual time=1.630..1.631 rows=1600.00 loops=1)
              Buckets: 2048  Batches: 1  Memory Usage: 101kB
              ->  Seq Scan on customers c  (cost=0.00..51.00 rows=1600 width=35) (actual time=0.005..0.777 rows=1600.00 loops=1)
Planning Time: 0.266 ms
Execution Time: 2.397 ms
```

### Invoices, newest first

```
Limit  (cost=10.55..29.55 rows=50 width=24) (actual time=0.201..0.240 rows=50.00 loops=1)
  ->  Incremental Sort  (cost=10.55..11563.65 rows=30392 width=24) (actual time=0.200..0.213 rows=50.00 loops=1)
        Sort Key: issued_on DESC, sequence DESC, id DESC
        Presorted Key: issued_on
        Full-sort Groups: 1  Sort Method: quicksort  Average Memory: 29kB  Peak Memory: 29kB
        ->  Index Scan Backward using invoices_issued on invoices  (cost=0.29..10431.98 rows=30392 width=24) (actual time=0.012..0.099 rows=61.00 loops=1)
              Index Searches: 1
Planning Time: 0.067 ms
Execution Time: 0.271 ms
```

### Payments, newest first

```
Limit  (cost=0.29..4.21 rows=50 width=20) (actual time=0.008..0.044 rows=50.00 loops=1)
  ->  Index Only Scan Backward using payments_paid_on on payments  (cost=0.29..2369.45 rows=30209 width=20) (actual time=0.007..0.026 rows=50.00 loops=1)
        Heap Fetches: 0
        Index Searches: 1
Planning Time: 0.047 ms
Execution Time: 0.062 ms
```

### Invoices of one job

```
Bitmap Heap Scan on invoices  (cost=4.30..12.19 rows=2 width=983) (actual time=0.014..0.016 rows=2.00 loops=1)
  Recheck Cond: (job_id = 'e41512ce-2dde-44c1-8dcb-7c13856aa9ba'::uuid)
  Heap Blocks: exact=1
  ->  Bitmap Index Scan on invoices_job  (cost=0.00..4.30 rows=2 width=0) (actual time=0.008..0.009 rows=2.00 loops=1)
        Index Cond: (job_id = 'e41512ce-2dde-44c1-8dcb-7c13856aa9ba'::uuid)
        Index Searches: 1
Planning Time: 0.056 ms
Execution Time: 0.031 ms
```
