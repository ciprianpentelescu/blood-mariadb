# Blood MariaDB 0.4.0 validation

[Results by scenario](RESULTS.md) · [PDF report](report.pdf) · [Interactive report](report.html) · [Getting started](blood/GUIDE.md) · [Operations](blood/OPERATIONS.md)

The [driver](blood/README.md) speaks the MariaDB protocol directly and uses
Blood's `sql`, `tls`, and `tls.io` packages. It is written entirely in Blood.
The Node.js and Rust programs are independent clients used for comparison.
PowerShell starts the test servers and measures Windows processes. The driver
has no dependency on those tools.

**Experimental release.** The [Blood 0.0.28 maintainers](https://github.com/anomalyco/blood/blob/v0.0.28/README.md)
warn that their cryptography and TLS implementations are unaudited and advise
against production use. Local tests do not establish how a public server,
another operating system, disk failure, or replication would affect a deployment.

## What's in this snapshot

| Path | Contents |
| --- | --- |
| [blood/](blood/) | Version 0.4.0, example program, unit and integration tests, and measurement clients |
| [baseline/](baseline/) | Version 0.3.0 used in the BLOB comparison. The harness adds [before.blood](before.blood) to a temporary copy to reproduce three earlier behaviors. |
| [node/](node/) and [rust/](rust/) | Reference clients with locked dependencies |
| [windows/](windows/) | Scripts to run the tests on disposable databases with synthetic data |
| [results/](results/) | Raw measurements, run order, server counters, CSV tables, and [summary JSON](results/summary.json) |
| [history/](history/) | Earlier measurements used to explain the Windows connection delay |
| [analyze.mjs](analyze.mjs) and [results.test.mjs](results.test.mjs) | Statistical analysis and independent checks of the results |
| [report.mjs](report.mjs) and [report.css](report.css) | Generator and stylesheet for the standalone HTML report and Markdown results |
| [SHA256SUMS](SHA256SUMS) | SHA-256 checksums for the distributed files |

The English edition retains the original measurements and benchmark programs.
The translated documentation and example fixtures use English identifiers and
Unicode sample text. The archive excludes passwords, database directories,
certificates, keys, executables, and installed modules.

## Verify the files and rebuild the reports

Run these commands from the extracted validation directory. Check the
manifest before building any binaries.

```powershell
foreach ($line in Get-Content -LiteralPath .\SHA256SUMS) {
    $expected, $file = $line -split '  ', 2
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) {
        throw "Checksum mismatch for $file"
    }
}
```

Recompute the results with Node.js 26. The analysis and report generator
use only built-in modules, so you can run them without npm packages or a
database server.

```powershell
node analyze.mjs
node --test results.test.mjs
node report.mjs
```

To inspect one section, run a command such as `node analyze.mjs results blobs`.
The available sections are `tests`, `blobs`, `speed`, `soak`, `pool`, `recovery`,
`attempts`, `pressure`, and `restart`.

Open `report.html` locally to switch between TCP and TLS 1.3. If you are
reading this on GitHub, [download the standalone HTML report](https://github.com/ciprianpentelescu/blood-mariadb/releases/download/v0.4.0/report.html)
and open it in a browser. It works offline. Printing includes both transports.
To reproduce `report.pdf`, print the report on A4 paper with background
graphics enabled and browser headers and footers disabled.

## Run the tests on Windows

Install PowerShell, Blood 0.0.28 with Git and a working native linker,
Node.js with npm, and Rust with Cargo on Windows x64. Extract the Windows
builds of MariaDB 10.11.14, 11.4.5, and 12.1.2. The tested builds included
`auth_ed25519.dll`. The 12.1.2 server also had
[PARSEC](https://mariadb.com/docs/server/reference/plugins/authentication-plugins/authentication-plugin-parsec)
enabled. Each server needs to listen on `127.0.0.1` and `::1`. Use an available
port and adjust the example paths to match your installation.

```powershell
Push-Location .\blood
blood pkg fetch
blood check --frozen
blood lint
blood test --engine vm --skip-tag live
blood test --engine vm -k "wire length and packet sequence property" --seeds 0:1024
blood build example.main --release -o maria-probe.exe
blood build loadtest.main --release -o maria-load.exe
blood build poolsize.main --release -o poolsize.exe
Pop-Location

Push-Location .\baseline
blood pkg fetch
blood build loadtest.main --release -o maria-load.exe
Pop-Location

Push-Location .\node
npm.cmd ci --ignore-scripts --no-audit --no-fund
Pop-Location
Push-Location .\rust
cargo build --locked --release --bins
Pop-Location

$probe = Join-Path $env:TEMP ('blood-attempts-' + [guid]::NewGuid().ToString('N'))
& .\windows\build-attempts.ps1 -WorkDir $probe
$work = Join-Path $env:TEMP ('blood-maria-' + [guid]::NewGuid().ToString('N'))
$paths = @{
    WorkDir = $work
    Maria10 = 'C:\tools\mariadb-10.11.14-winx64'
    Maria11 = 'C:\tools\mariadb-11.4.5-winx64'
    Maria12 = 'C:\tools\mariadb-12.1.2-winx64'
}
& .\windows\verify.ps1 @paths
```

If Cargo uses a different target directory, add the path to the benchmark
executable as `RustExe` in `$paths`. The test machine used the GNU Rust toolchain
with `RUSTFLAGS=-C link-self-contained=yes`. Blood used LLVM-MinGW and an
external Windows linker adapter. Configure the toolchain for your system.
The harness leaves Windows services and the system trust store unchanged.

[verify.ps1](windows/verify.ps1) runs each group in turn and writes its output
to a new directory. Allow time for compilation, the functional tests, BLOB
transfers, and the other scenarios in addition to the 600 one-second cycles
per process in the soak test.

To run just one group, give [server.ps1](windows/server.ps1) a fresh working
directory. This example includes fault tests. Run them only against the
disposable loopback instance created by the script.

```powershell
$work = Join-Path $env:TEMP ('blood-test-' + [guid]::NewGuid().ToString('N'))
& .\windows\server.ps1 -MariaDBRoot 'C:\tools\mariadb-12.1.2-winx64' -WorkDir $work -Mode Test
```

**Keep the working directory private.** Each instance uses locally generated
credentials and test certificates. The server data and private key remain in
the temporary directory after shutdown. Export only the reviewed output from
[export.ps1](windows/export.ps1). Once the instances have stopped and the
results are saved, you can discard the temporary test directory.

## Reliability checks

### Documentation examples

[guides.ps1](windows/guides.ps1) extracts all ten Blood code blocks from the
[driver README](blood/README.md), [getting started guide](blood/GUIDE.md), and
[operations guide](blood/OPERATIONS.md). One block declares a row type. The
other nine run as tests in the separate `example` package. The harness supplies
credentials, a loopback port, the test certificate's hostname, temporary tables,
sample data, and assertions in a working copy on a separate MariaDB 12.1.2
instance.

[All nine examples passed](results/guides/tests.txt). They are counted
separately from the 77 package tests. [Server counters](results/guides/server.csv)
confirm 13 prepared executions, one TLS connection, two separate binary data
transfers, and one COMMIT. To rerun just these examples, use the commands below.

```powershell
$examples = Join-Path $env:TEMP ('blood-examples-' + [guid]::NewGuid().ToString('N'))
& .\windows\guides.ps1 -WorkDir $examples -MariaDBRoot 'C:\tools\mariadb-12.1.2-winx64'
```

### Transaction behavior before and after the fixes

The three [0.3.0 tests](before.blood) pass when they reproduce each earlier
problem on a disposable MariaDB 12.1.2 instance. See the [test output](results/before12/tests.txt)
and [server counters](results/before12/server.csv). One test shows how a failed
CREATE TABLE can commit an earlier write. The others cover transaction chaining
and identical transaction IDs on two sessions.

In [0.4.0](blood/transaction_tests.blood), the driver checks the statement prefix
before sending a statement in a managed transaction. A separate connection
verified that ROLLBACK left the earlier update uncommitted. Additional tests
cover lost commit and autocommit replies, failure to close a statement after
an acknowledged write, InnoDB lock contention, and
[repeated requests with one key](blood/request_tests.blood).
These cases exercise specific configurations. They cannot establish isolation
for every SQL statement or deployment.

All 77 tests on MariaDB 12.1.2 also passed under
[`blood test --guard`](results/guard12/tests.txt) and
[`blood test --guard=underflow`](results/underflow12/tests.txt).
The [offline run](results/offline.txt) contains 22 tests, including two for
percentile calculations. A separate property test checked 1,024 generated
cases. The harness explicitly enables the live tests and skips only the
PARSEC-specific test on versions without that plugin.

### Eight workers sharing two sessions

`-Mode Pressure` starts one process per transport. In each of three rounds,
eight workers request 500 sessions each from the same two-slot pool. The
acquisition deadline is five seconds. At most six requests can wait for a
slot. A slot reserved for the first waiter counts once, and a new arrival
cannot jump ahead of that waiter.

On each checkout the worker checks that a session variable starts empty,
writes a worker-specific value, and reads it back. This accounts for
72,000 prepared executions plus two transport checks. The analysis verifies
the server counters, transport, peak occupancy, sessions created, reused
and closed, timeouts, and errors.

Acquisition timing starts just before entering `Checkout` and ends when the
worker receives a session. The total round time also includes SQL commands,
reset, and scheduling. Each reported percentile is the median of the three
per-round percentiles.

### Controlled server restarts

`-Mode Restart` starts one TCP client and one TLS client. Each client owns
an InnoDB table and a two-slot pool. On each round, one session adds 1,000
to a value in an open transaction. The second session checks the committed
value and returns to the pool. The harness verifies which process owns the
test port, checks the data through a third connection, and gracefully stops
the temporary MariaDB instance. Both clients keep running.

While the server is down, each client checks that it detects the lost
connection and that a fresh acquisition fails. The harness restarts MariaDB
in the same directory and verifies the data before signaling the clients.
Each client rereads the old value, commits a single increment of one, and
checks the result. After three rounds both tables must contain 3. See the
[independent observations](results/restart/restart-server.csv),
[final values](results/restart/restart-final.csv), and
[Blood client](blood/loadtest/operations.blood).

| Field | Interval |
| --- | --- |
| `ready_to_result_ns` | From observing the ready signal through acquiring a new session, verifying the value, and returning the session to the pool |
| `startup_ms` | From server startup through the coordinator's data checks |
| `down_ns` | Time to detect an intentionally failed acquisition while the server is offline |

These intervals are reported separately. This test covers controlled restarts.
It leaves abrupt host failure, data corruption, and primary failover untested.

## Reading the benchmarks

### 1 MiB transfers

The main comparison uses native authentication and the same prepared query,
`SELECT CAST(? AS BINARY)`. Each client, transport, and round gets a fresh
process. Connection setup and ten warm-up transfers precede 100 timed
transfers. Every reply is checked in full. One operation sends 1 MiB and
receives 1 MiB. The rate measures complete round trips, including client work.

Each of the eight clients or variants occupies every position in the run
order once. `Com_stmt_execute` must increase by 111 per process, including
the query that checks the transport. `Com_stmt_send_long_data` confirms use
of the [long data command](https://mariadb.com/docs/server/reference/clientserver-protocol/3-binary-protocol-prepared-statements/com_stmt_send_long_data).
The 0.4.0 `inline` variant disables that command. Three more variants explicitly
prepare the statement once and compare changing input, extraction through
`scalar_blob`, and reuse of a constant argument.

The rate for a round is the number of operations divided by the elapsed time
of the timed loop. The nearest-rank method gives the 95th percentile (p95)
of that round's latency samples. The report takes the median of the rates
and, separately, the median of the p95 values. Percentages compare medians.
The range spans the slowest and fastest rounds. All rounds count. Scheduling,
allocation, and loopback transport variability can be especially visible in p95.

### Queries and connection setup

Three rounds run sequentially with the client order rotated. The database is
on the same machine. Each connection benchmark opens and closes 100 physical
sessions without a pool. Blood repeats just the connection benchmark with
dedicated Ed25519 and PARSEC accounts. Query benchmarks use native accounts
for all clients. Parallel scenarios run 10,000 reads per worker with 1, 2, 4,
or 8 workers. Aggregate throughput includes pool overhead.

Memory peaks in [summary-speed.csv](results/summary-speed.csv) apply to the
entire process and repeat across its scenarios. For the memory used by a BLOB
workload in isolation, use [summary-blobs.csv](results/summary-blobs.csv).
The raw `speed/*-*.csv` measurements include a 1 MiB workload that follows
other scenarios in the same process. The main BLOB comparison uses only
the isolated processes in [blobs/](results/blobs/).

### Recording interruptions

Clients run one at a time during the speed measurements. The throughput
median uses three complete rounds for each client. The
[interruption log](results/speed/interruptions.csv) contains only a header
when there were no retries. This edition keeps earlier campaigns separate.

Only `-Mode Speed` supports `-RetryTimeouts 2`. This setting lets the harness
repeat an entire measurement process at most twice after an explicit timeout.
It defaults to zero. The log and `interrupted-*.csv` files retain interrupted
runs. The driver never retries failed SQL statements automatically. Writes
to persistent tables are disabled in the speed benchmark.

### Why the earlier test showed 91 connections per second

The [0.2.0 summary](history/v020.csv) and [stage timings](history/stages.csv)
come from an earlier campaign. In `v020.csv`, filter for `transport=tcp` and
either `case=connect_close` or `case=blob_1m`. In `stages.csv`, use
`tag=phasetime`, `link=tcp`, and `method=default`. The first experiment
measured throughput over six rounds. The second timed individual stages
for another 100 connections. These data are excluded from 0.4.0 statistics.

On Windows the [connection code](blood/socket.blood) waits up to 5 ms for
the server greeting when a connection is pending. For BLOBs,
[sending long data separately](blood/long.blood) avoids constructing an
execution packet containing the entire block. Compare `blood040` and
`inline` on the same transport to isolate this change in 0.4.0.

### Individual physical connection attempts

`-Mode Attempts` records every attempt, including timeouts and rejected
connections. It never repeats a failed attempt. Each of five configurations
makes 1,000 TCP and 300 TLS attempts on the same server. Each client first
checks its transport, then opens and closes individual sessions without
a pool. Timings include failures. The table subtracts control and monitoring
sessions from the server's `Connections` counter and checks that successful
connection IDs are unique. Reference clients use native authentication.

For Blood, [build-attempts.ps1](windows/build-attempts.ps1) copies the sources
to a new workspace and uses [attempts/main.blood](attempts/main.blood) as the
entry point only in that copy.

### Memory and the ten-minute soak

[memory.ps1](windows/memory.ps1) reads
[Windows process counters](https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-process_memory_counters_ex2).
Resident memory includes shared pages. Windows supplies the process peak.
Committed private memory can include nonresident pages. These figures
overlap and must be read separately. One MiB is 1,048,576 bytes.

The pool experiment uses a fresh process for each of 1, 8, and 16 sessions.
It takes the median of the samples collected 0.5 to 2 seconds after each
phase marker. Blood's buffer counters exclude decoded SQL results and TLS.

| Field in [usage.csv](results/soak/usage.csv) | Meaning |
| --- | --- |
| `working_bytes` | Total resident process memory |
| `private_working_bytes` | Resident memory private to the process |
| `private_bytes` | Committed private memory |
| `peak_working_bytes`, `peak_private_bytes` | Windows process peaks |

All five fields use bytes. [Processor time](https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.process.totalprocessortime)
accumulates across threads. The [handle count](https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.process.handlecount)
includes other Windows resources as well as sockets. The report compares
the medians for minutes 2 and 10.

The soak runs ten processes concurrently for 600 seconds at a fixed rate.
Each process keeps a separate transaction session and a pool of four sessions.
Each worker verifies a batch of 250 reads per second. Every second the
transaction session updates one value, alternates between COMMIT and ROLLBACK,
and reads the result. Every ten seconds it also checks a duplicate-key error
and a 1 MiB block with three changed regions. All processes check counts and
data integrity. The harness samples process memory about once a second and
MariaDB counters every 30 seconds.

Per process there are 600,000 reads, 403 setup and warm-up operations,
2,400 periodic checks, and 180 extra operations. The independent MariaDB
counter must show 6,029,830 prepared executions in total. Monitoring uses its
own connections. Changes in committed private memory use the medians for
minutes 2 and 10. Other processes and operating system page reuse can cause
fluctuations.

### Connection recovery

A separate server uses `wait_timeout=2`. The harness either waits for an
idle connection to expire or imposes an 80 ms limit on a command that
would take 250 ms. It then measures how long it takes to acquire a working
connection, read the value 42, and return the session to the pool. The
disconnects are intentional. The [transaction fault tests](blood/fault_tests.blood)
also cover the case where the client loses a write acknowledgment.
