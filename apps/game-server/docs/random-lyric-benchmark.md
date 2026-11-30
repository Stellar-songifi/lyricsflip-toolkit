# Random lyric pick benchmark

`LyricsService.getRandom` runs once per round. It used to be
`ORDER BY RANDOM() LIMIT 1`. It now counts the candidates, then picks a random
offset in the primary-key index:

```sql
SELECT COUNT(*) FROM lyrics;
SELECT * FROM lyrics
WHERE id = (SELECT id FROM lyrics ORDER BY id OFFSET :offset LIMIT 1);
```

## Results

Postgres 16 in Docker, synthetic catalog, `pgbench` with one client for 8 s,
average latency of one pick (both statements for the new version):

| Rows    | `ORDER BY RANDOM()` | Count + offset |
| ------- | ------------------- | -------------- |
| 10,000  | 3.3 ms              | 0.9 ms         |
| 100,000 | 30.0 ms             | 6.8 ms         |

## Plans

Old, 100,000 rows:

```text
Limit
  ->  Sort  (Sort Key: (random()), top-N heapsort)
        ->  Seq Scan on lyrics
```

New, worst-case offset:

```text
Index Scan using lyrics_pkey
  Index Cond: (id = $0)
  InitPlan 1
    ->  Limit
          ->  Index Only Scan using lyrics_pkey   (Heap Fetches: 0)
```

The count and the offset walk still grow linearly with the catalog. If it
reaches millions of rows, consider `TABLESAMPLE` or a random-key column.
