# Verification of 0.3.0

Tested on Windows x64 with Blood 0.0.28. Each official MariaDB Windows build
ran on IPv4 and IPv6 loopback in an isolated data directory with temporary
accounts. Every release test ran with verdict caching disabled.

| Server | Offline tests | Live tests | Read-only probe sessions | Authentication |
| --- | ---: | ---: | ---: | --- |
| MariaDB 10.11.14 | 18 | 33 | 4 | native, ed25519 |
| MariaDB 11.4.5 | 18 | 33 | 4 | native, ed25519 |
| MariaDB 12.1.2 | 18 | 34 | 6 | native, ed25519, PARSEC |

All listed tests passed. The 18 offline tests include 16 driver tests and
two percentile tests in loadtest. PARSEC was explicitly filtered from
servers where it was unavailable. The separate probe verified parameter
42 for every account over both TCP and TLS 1.3. Across the functional
suite alone the server recorded 145, 145 and 146 prepared executions
respectively and 50 long-data commands on each server. Negative login,
timeout and disconnection tests deliberately cause server abort counters.
Each run ended with zero prepared handles on the server.

Blood was linked with LLVM-MinGW and an external Windows toolchain
compatibility adapter. No native client bindings are included. Other
operating systems and the system-root TLS path were not exercised.

## Offline tests

After `blood pkg fetch`, run these commands from the workspace root.

```sh
blood check
blood lint
blood test --engine vm --skip-tag live
blood test --engine vm -k "wire length and packet sequence property" --seeds 0:512
```

Unit cases cover handshake truncation, capability negotiation, authentication
selection, a PARSEC known-answer check, malformed rows, lengths, error packets,
BLOB preflight and binary bindings.
The final command runs 512 generated framing and length cases.

## Live tests

Use a disposable local MariaDB instance. The suite creates temporary InnoDB
tables, changes session state, tests rejected logins, deliberately times
out a query and transfers a binary value exceeding 16 MiB. The server needs
a 64 MiB max_allowed_packet, the SEQUENCE engine, a database using utf8mb4
and a dedicated account with access to that database. The suite needs no
global administrator credentials. Keep the port local.

Enable IPv4 and IPv6 loopback on the same port for the full suite. Allow the
test account from both addresses. For the TLS fixture, configure a server
certificate issued by a private test CA with a DNS subject alternative name
of localhost and no IP subject alternative name for 127.0.0.1. A negative
test verifies that this IP fails hostname validation. Do not install the
test CA as a system root. Set BLOOD_MARIA_TEST_CA to its PEM contents.

For the full matrix create a native primary account and a separate
`blood_ed` account with the ed25519 plugin and a test-only password of exactly
32 UTF-8 bytes. Set `BLOOD_MARIA_ED_PASSWORD` to that account's password.
On 12.1.2 the test server also had `blood_parsec` using PARSEC and a 37-byte
password supplied via `BLOOD_MARIA_PARSEC_PASSWORD`. On servers without
PARSEC add `--skip-tag parsec`. Do not pass real application secrets.

### Connection fault tests

Set `BLOOD_MARIA_FAULT_TESTS=1` **only on a disposable instance** with the
database name `blood_test`. Tests use unique, ordinary InnoDB tables so a
second connection can verify committed state. A table is dropped only
after its CREATE succeeds. A hard interruption can leave a test table
behind. Two scenarios use [KILL CONNECTION](https://mariadb.com/docs/server/reference/sql-statements/administrative-sql-statements/kill)
on another test session owned by the same test user. No global process
privileges are needed. Both plain TCP and TLS are tested.

The test-only `InterruptedIo` layer can discard a real COMMIT reply and
report EOF to the driver. A separate observer checks that the original
update persisted exactly once, the lost session reports
`commit_uncertain()`, and a second attempt on that session fails. The
same layer can stop a BLOB write after the first chunk. Another test
forces a client timeout after a write and checks the row lock and
rollback from another connection. None of these hooks are selected in
normal operation.

In PowerShell, after setting the credentials and database as described in
[the guide](GUIDE.md), set the test options before invoking Blood.

```powershell
$env:BLOOD_MARIA_LIVE = '1'
$env:BLOOD_MARIA_IPV6 = '1'
$env:BLOOD_MARIA_FAULT_TESTS = '1'
$env:BLOOD_MARIA_TEST_CA = Get-Content -Raw -LiteralPath '.\test-ca.pem'
$env:BLOOD_NO_VERDICT_CACHE = '1'
blood test --release --show-output
```

The live suite always targets loopback. MARIADB_PORT selects the port.
To run only those cases, add `--tag live`. Without BLOOD_MARIA_LIVE=1,
live tests return immediately and the Blood runner can count them as passes.
The IPv6, TLS, plugin and fault tests also return early if their respective
fixture variables are absent. Use `--skip-tag live` when reporting offline results.

The tests cover positional binding and SQL templates, BIGINT precision,
Unicode including supplementary characters, embedded NUL, BLOB, DECIMAL,
temporal types, multiple packets, sequence wraparound, insert IDs, RETURNING,
duplicate-key recovery, statement cache eviction, transactions, savepoints,
timeouts, bounded row counts, concurrent pool users, reset and reuse.
Two additional loopback listeners check a silent greeting and a refused TCP
connection. Both use ephemeral ports assigned by the operating system.
The server must receive a clean schema name on every checkout, even after
the previous checkout selected a different database.

## Load checks

The [loadtest program](loadtest/README.md) can check
real query results at up to eight concurrent checkouts, measure binary
round trips, validate transactions and exercise pool recovery. Run the
load program separately from the functional tests on its own disposable
server. The 10-minute soak uses a fixed pace of four workers with 250 reads each
per second. An independent session alternates commits and rollbacks.
Set `BLOOD_BENCH_VARIANT=blobs` to check a changing 1 MiB echo every ten
seconds. A finite run cannot certify absence of leaks or production safety.
