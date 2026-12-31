# MariaDB load checks

This executable is a Blood workspace member. It uses the public driver, the SQL
layer and the Blood standard library. The driver has no dependency on another
database client. The separate comparison package contains the Node.js and Rust
programs and a Windows process observer.

## Local setup

Use a disposable MariaDB instance listening on IPv4 loopback, a dedicated
account with a password and a schema named `blood_test` in utf8mb4. Enable
InnoDB and the SEQUENCE engine. The measurements used a 64 MiB
`max_allowed_packet`. Keep unrelated workloads off the test server. The
program checks the selected transport from the session status before timing.
It opens a separate connection for this check.

From the workspace root, use PowerShell with Blood 0.0.28 and its native tools
in PATH. Set the port to match the local server.

```powershell
blood pkg fetch
blood check
blood lint
blood test --engine vm --skip-tag live
blood build loadtest.main --release -o maria-load.exe

$env:MARIADB_PORT = '3306'
$env:MARIADB_DATABASE = 'blood_test'
$env:BLOOD_THREADS = '8'
$env:MARIADB_AUTH = 'native'
$env:BLOOD_BENCH_TLS = '0'
$env:BLOOD_BENCH_MODE = 'speed'
$env:BLOOD_BENCH_ROUNDS = '3'
$env:BLOOD_BENCH_WRITES = '0'
$login = Get-Credential -Message 'Local benchmark account'
$env:MARIADB_USER = $login.UserName
$env:MARIADB_PASSWORD = $login.GetNetworkCredential().Password
try {
    .\maria-load.exe | Set-Content -Encoding ascii '.\performance.csv'
    if ($LASTEXITCODE) { throw 'Benchmark did not finish' }
} finally {
    $env:MARIADB_PASSWORD = $null
    $login = $null
}
```

Set the variables for each scenario before the program runs. For TLS 1.3, use a
certificate valid for localhost and set these two variables. The client
requires verification against the supplied test CA.

```powershell
$env:BLOOD_BENCH_TLS = '1'
$env:BLOOD_MARIA_TEST_CA = Get-Content -Raw -LiteralPath '.\test-ca.pem'
```

## Modes

| BLOOD_BENCH_MODE | Checks |
| --- | --- |
| `connect` | 100 authenticated physical connections per round, including close. Select `native`, `ed25519` or `parsec` via `MARIADB_AUTH` with appropriate credentials. |
| `speed` | Physical connection and close, checkout and reset, PING, parameterized SELECT with and without statement reuse, primary key lookup, 1,000-row reads, 64 KiB and 1 MiB binary echoes, and pooled reads at 1, 2, 4 and 8 workers. The default is three rounds. |
| `memory` | Set `BLOOD_BENCH_CASE` to `open_idle`, `select_cached`, `parallel8`, `rows_1000`, `blob_1m`, `blob_changed`, `blob_moved` or `blob_bound`. Start a fresh process for each case. Read peak working set and private commit from the OS. The idle case runs one query and holds the connection for two seconds. Its CSV timing is for the query alone. |
| `soak` | Set `BLOOD_BENCH_SECONDS` (default 600, maximum 86,400) and `BLOOD_BENCH_BATCH` (default 250, maximum 10,000). Each second, four workers check one batch each. A fifth connection checks an InnoDB update, alternating commit and rollback, and a duplicate-key error every tenth cycle. A change to the fifth connection's server ID fails the test. |
| `recovery` | Start a separate disposable server with `--wait-timeout=2`. For each of five rounds by default, verify that the pool detects a stale connection after 2.5 seconds of inactivity. Also check a client timeout of 80 ms on `SELECT SLEEP(0.25)`. Both cases check that a new session answers 42. A dropped connection is intentional. |
| `pressure` | Eight workers share two slots, with at most six pending tickets, a 5 s acquisition deadline and 500 checkouts per worker by default. Each verifies clean state, sets its own value and reads it back. The pool drains after each round. |
| `restart` | Run only through the dedicated Windows validation harness. Two long-lived Blood clients hold a pending transaction and one idle session each, while the harness restarts its own disposable MariaDB process. |

The 1 MiB memory cases include ten warm-up echoes and 100 timed, fully
checked echoes. `blob_1m` uses the SQL template unchanged from 0.2.1.
`blob_bound` reuses a statement and a single constant argument.
`blob_changed` changes the start, middle and end of the input on every call
and rebinds it to the same statement. `blob_moved` applies the same changes
and uses `mariadb.scalar_blob` to consume the result without the final clone.
Set `BLOOD_BENCH_VARIANT=inline` to disable separate BLOB transfers.
Use `BLOOD_BENCH_VARIANT=blobs` with `soak` for one additional changing
1 MiB echo every ten seconds, alternating the two result conversions.
The default soak duration is ten minutes. The workload is paced.

`BLOOD_BENCH_ROUNDS` allows 1 through 50 rounds for speed and connect and up to 100 for
recovery. SQL writes to a persistent table require a separate opt-in. Set
`BLOOD_BENCH_WRITES=1` for the two speed cases that measure single-row
autocommit and 50 INSERT statements in one transaction. Each creates its own
ordinary InnoDB table `blood_perf_020`, checks affected rows, row count and
the sum of IDs, then drops it. The client checks `innodb_flush_log_at_trx_commit=1`.
Creation fails if the name exists. An interrupted run may leave the test table.
Use only a dedicated database. The restart harness additionally requires a
fresh directory marked by the coordinator in `BLOOD_BENCH_SYNC` and creates
persistent InnoDB tables `blood_restart_tcp` and `blood_restart_tls` in the
temporary instance. It preserves those tables so a separate observer can
check the values after the clients exit. The other modes use connections
or temporary tables.

## CSV

A zero exit status and the complete row count are both required. In speed mode
each round emits 13 records without the optional writes and 15 with them.
All durations are nanoseconds. Throughput is `completed * 1e9 / elapsed_ns`.
For `transaction_50`, this yields transactions per second. Multiply by 50
for rows per second. For `rows_1000`, one operation fetches and verifies
1,000 rows. An echo sends and then receives a payload of `bytes_per_op` bytes.

Percentiles use nearest ranks on individual operations, pooling worker samples
within each run. Sorting and printing follow the timed section. The parallel
wall time includes task setup, pool checkout and return. Individual SELECT
timings exclude that setup. In soak mode, `elapsed_ns` covers the active
parallel batch and `wall_ns` includes the pacing delay and checks since the
start. The fixed pace makes this a stability test. The `idle` and `discarded`
columns are pool counters where applicable. Recovery timings start after
the forced failure or idle delay.

A memory profile includes the runtime, driver, worker resources, validation and
sample storage. The server is a separate process. A finite run can reveal
growth over the observed interval. It cannot rule out every possible leak.

## Pool pressure and controlled restart

Both new modes use distinct CSV headers. Pressure reports individual
acquisition latencies, including login or PING. Elapsed time includes SQL,
session reset and task scheduling. Each process runs three rounds by
default. Set `BLOOD_BENCH_BATCH` to change checkouts per worker or
`BLOOD_BENCH_ROUNDS` to change rounds. The published pressure test checks
24,000 leases over both transports and cross-checks the statement counts.

Restart mode defaults to three cycles (maximum ten). The Windows harness
waits until both clients have pending writes before shutting down MariaDB.
Each client observes its old socket failing and one deliberate connection
failure while the server is down. After restart, a new observation session
checks the former committed values before clients are released. Each client
then verifies those values, commits one increment and verifies again. The
`ready_to_result_ns` timer starts when the client sees the ready marker.
It excludes server startup and the client's polling interval. The test
covers an orderly server shutdown with InnoDB rollback on loopback.
