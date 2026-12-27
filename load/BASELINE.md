# Load-test baseline

## Run metadata and baseline compatibility

Every summary written by `load/all.js` (and every entry in `load/baseline.json`) carries a
`metadata` block that identifies the run:

| Field | Meaning |
| --- | --- |
| `commit` | Git SHA of the tree under test (`GITHUB_SHA`, falling back to `git rev-parse HEAD`). |
| `environment` | `mock`, `staging` or `production`-like target name (`ENVIRONMENT`). |
| `storage_mode` | `mock` for the in-process settlement harness, `postgres` for a real game server (`STORAGE_MODE`, or inferred from `BASE_URL`). |
| `scenario_sizes` | Per-scenario load shape: VUs, duration, ramp, backlog size, rounds. |
| `k6_version`, `node_version`, `timestamp` | Toolchain and capture time. |

`load/compare-baseline.js` only compares a summary against a baseline whose metadata is
**compatible**:

- `storage_mode` must match exactly. A `mock` summary can never be compared against a
  `postgres` baseline (or vice versa); the comparison exits non-zero with a
  `incompatible storage mode` error instead of reporting deltas.
- `environment` must match, unless `--allow-environment-mismatch` is passed explicitly.
- `scenario_sizes` must match for each scenario being compared (VUs, duration, backlog). A run
  with a different backlog or VU count is reported as `incompatible scenario size` rather than
  silently producing a misleading delta.
- `commit` is informational: deltas are always printed with both the baseline commit and the
  candidate commit so a reviewer can see exactly which trees are being compared.

If no compatible baseline exists, the comparison fails closed. This is what prevents the
committed mock bootstrap from passing as a full-stack comparison.

## Bootstrap baseline (not a production SLO)

No staging URL or credentials were supplied with this change, so the committed baseline was
measured by running `load/all.js` against the local mock settlement harness on
2026-11-25 (k6 2.4.0, Node 22, `MOCK_LATENCY_MS=5`, `MOCK_JITTER_MS=10`, `MOCK_ROUNDS=3`).

| Scenario | VUs | Backlog | p95 | p99 | Errors | Success | Throughput |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `solo_play` | 10 | – | 15.75 ms | 16.76 ms | 0% | 100% | 780.74 req/s |
| `head_to_head_staking` | 10 | – | 15.69 ms | 16.65 ms | 0% | 100% | 784.29 req/s |
| `reconcile_backlog` | 5 | 200 backlogged wagers | 59.88 ms | 64.64 ms | 0% | 100% | 137.41 req/s |

Run shape: 2s ramp-up, 10s steady state, 2s ramp-down for the ramping scenarios; 10s constant load
for reconciliation. The harness swept all 200 backlogged wagers. Head-to-head settlement reached a
terminal state with a p95 wait of 67 ms after the final stakes. Machine-readable values are in
[`baseline.json`](./baseline.json).

**This is a bootstrap, not a staging baseline.** Its numbers describe the mock harness, not the
Postgres-backed game server, and must not be used to assert production readiness. The committed
`baseline.json` records `storage_mode: "mock"` and `environment: "mock"`, so any full-stack
summary is rejected as incompatible rather than diffed against it. Replace it with a staging run
before treating CI as a performance gate.

## How to establish the staging baseline (repeatable full-stack capture)

The capture is repeatable: run the same commands against the same commit and the same
`scenario_sizes`, and the resulting summary is directly comparable to the previous one. Record
the commit, environment, scenario sizes and storage mode in the summary (they are written
automatically) and commit the summary alongside the baseline so the provenance is auditable.

```bash
# 1. Provision JWTs for the staging-like game server (see README.md).
npm ci
node load/provision-tokens.js --base-url https://staging.example.com --count 20 --out load/tokens.txt

# 2. Run against the staging-like environment.
#    STORAGE_MODE=postgres marks this as a full-stack run; ENVIRONMENT and GITHUB_SHA are
#    recorded in the summary metadata so the run can be matched to a compatible baseline.
BASE_URL=https://staging.example.com \
WAGER_BASE_URL=https://staging.example.com \
RECONCILE_TRIGGER_URL=http://127.0.0.1:4555 \
ENVIRONMENT=staging \
STORAGE_MODE=postgres \
LOAD_TOKEN_FILE=load/tokens.txt \
LOAD_VUS=50 LOAD_DURATION=5m RECONCILE_BACKLOG=2000 \
GITHUB_SHA="$(git rev-parse HEAD)" \
SUMMARY_EXPORT=staging-summary.json \
k6 run load/all.js

# 3. Review the printed p95/p99, error-rate and RPS table, then promote it.
#    update-baseline.js refuses to overwrite a baseline with a summary whose storage mode
#    or environment differs unless --force is passed, so a mock run cannot silently
#    replace the staging baseline.
BASELINE_SOURCE='staging run, 50 VUs, 5m, 2000 backlogged wagers' \
  node load/update-baseline.js staging-summary.json load/baseline.json

# 4. Compare a later run against the promoted baseline. Both commit SHAs are printed
#    with every delta; incompatible runs (mock vs postgres, different scenario sizes)
#    fail closed.
node load/compare-baseline.js load/baseline.json staging-summary.json
```

Commit `load/baseline.json`, the summary used to produce it, and the updated table in this file
in the same PR. Comparison tolerances are documented in [`README.md`](./README.md) and
implemented in [`compare-baseline.js`](./compare-baseline.js).

### Capturing a mock baseline (local development only)

```bash
MOCK_LATENCY_MS=5 MOCK_JITTER_MS=10 MOCK_ROUNDS=3 \
ENVIRONMENT=mock STORAGE_MODE=mock \
LOAD_VUS=10 LOAD_DURATION=10s RECONCILE_BACKLOG=200 \
GITHUB_SHA="$(git rev-parse HEAD)" \
SUMMARY_EXPORT=mock-summary.json \
k6 run load/all.js

node load/compare-baseline.js load/baseline.json mock-summary.json
# -> exits non-zero: incompatible storage mode (baseline: postgres, candidate: mock)
```

Mock runs are useful for smoke-testing the harness itself, but they are never a substitute for
a full-stack capture and are rejected by the comparator when the baseline is full-stack.

## Interpreting future runs

- **p95/p99** — HTTP latency under load; always compare per scenario, never in aggregate.
- **Errors** — `http_req_failed` rate. Non-2xx responses from auth, validation or a missing route
  show up here.
- **Success** — business-level checks: solo session finished, staked match reached `won`/`refunded`,
  reconcile sweep returned a valid result. Low success with low HTTP errors indicates a state-machine
  regression.
- **RPS** — achieved throughput at the configured VU count. A drop at unchanged VUs usually means
  lock contention or pool exhaustion.
- `head_to_head_staking.settle_wait_ms` — p95 time from the last stake to terminal settlement.
- `reconcile_backlog.swept_total` — number of backlogged wagers moved by sweeps during the run. Keep
  `RECONCILE_BACKLOG` constant when comparing runs.

Every comparison output includes the baseline and candidate `commit` SHAs, `environment`,
`storage_mode` and `scenario_sizes`, so two compatible runs always report their deltas together
with the identifiers of the trees they were measured on.
