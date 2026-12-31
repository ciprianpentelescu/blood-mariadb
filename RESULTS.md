# Blood MariaDB 0.4.0 test results

[Interactive report](report.html) · [PDF](report.pdf) · [Driver guide](blood/GUIDE.md) · [Methodology](README.md)

Local measurements on Windows x64 with MariaDB 12.1.2. Functional tests also cover two other server versions. The driver remains experimental.

## Eight workers sharing two connections

Eight workers shared two connections. Each worker checked for a clean session, wrote a session variable, and read it back. Across three rounds per transport, at most 6 requests waited at once.

| Transport | Checkouts | Queued | Reused | p95 (ms) | p99 (ms) | Errors |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Local TCP | 12,000 | 11,989 | 11,994 | 2.41 | 2.62 | 0 |
| TLS 1.3 | 12,000 | 11,983 | 11,994 | 2.86 | 3.31 | 0 |

Checkout time includes waiting and validating or opening a connection. The p95 and p99 values are medians of the percentiles for three rounds of 4,000 checkouts each.

## Controlled restarts

We restarted MariaDB three times with both clients still running. Each client had one open transaction and one idle session. A control connection checked the InnoDB values before and after each graceful restart.

| Transport | Rollbacks | Commits | Sessions discarded | Median (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Local TCP | 3 | 3 | 6 | 2.17 | 2.31 |
| TLS 1.3 | 3 | 3 | 6 | 4.79 | 5.18 |

Recovery time starts at the ready signal and includes opening a new connection, verifying the value, and returning the session to the pool. Median shutdown and startup times were 336 ms and 1,611 ms respectively, including local checks. Both are separate from recovery time.

We attempted 6 connections while the server was offline. All detected the outage. Median detection times were 2,008.7 ms over TCP and 2,008.2 ms over TLS. Disk failure, power loss, and replica failover remain untested.

## Transactions and lost acknowledgments

| Case | 0.3.0 | 0.4.0 |
| --- | --- | --- |
| DDL inside a transaction | In 0.3.0, creating a table that already existed failed, but the prior update persisted after ROLLBACK. | In 0.4.0, the driver rejects the statement before sending it. Only ROLLBACK can end the transaction. |
| Transaction ID from another session | In 0.3.0, two sessions could share a transaction number. | The 0.4.0 test rejected reads, COMMIT, and ROLLBACK using an ID from another session. |
| Server set to CHAIN | With 0.3.0, COMMIT started a new transaction and the driver marked the connection unusable. | Version 0.4.0 ends the transaction explicitly. Tests covered CHAIN and RELEASE for both COMMIT and ROLLBACK. |

The test dropped the COMMIT reply after the server applied the update. Recording a unique request key in the same transaction let a new session identify the operation. Two concurrent requests with the same key applied the change once. The application rejected the same key with different data.

Keep the request key and payload and verify both on the primary server. The driver never replays commands automatically. For a lost autocommit reply, check execution_uncertain() separately.

| Case | Observed behavior |
| --- | --- |
| Server time limit | With a 120 ms limit, MariaDB stopped the slow query with code 1969. The same session could roll back the transaction. The driver also preserved an existing 75 ms limit. |
| Client timeout | When the response arrived too late, the client abandoned the connection. The pool supplied a new session for the next request. |
| InnoDB lock contention | Two transactions requested the same row. On code 1205 the driver retired the affected session. MariaDB rolled back its previous write. |

See the [operations guide](blood/OPERATIONS.md) and [tested request reconciliation example](blood/request_tests.blood). All [nine documentation examples](results/guides/tests.txt) passed on a separate MariaDB 12.1.2 instance.

## 1 MiB transfers

Each operation sends 1 MiB and verifies the entire 1 MiB reply. Figures are medians from 8 rounds per configuration, each with 10 warm-up and 100 timed transfers. RAM is the median peak resident memory per process. The p95 column shows the median of the per-round 95th percentiles.

| Client | TCP/s | TCP p95 (ms) | TCP RAM (MiB) | TLS/s | TLS p95 (ms) | TLS RAM (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Blood 0.4.0 | 313.5 | 3.41 | 10.26 | 196.7 | 5.47 | 11.07 |
| Blood 0.3.0 | 337.4 | 3.34 | 10.18 | 197.2 | 5.45 | 11.02 |
| Node.js | 304.5 | 4.87 | 81.74 | 132.1 | 17.51 | 82.69 |
| Rust | 216.5 | 5.12 | 14.82 | 155.7 | 8.05 | 16.33 |

Local TCP · Throughput changed by -7.1% and peak RAM by +0.8% in Blood 0.4.0 compared with 0.3.0. Throughput for 0.4.0 ranged from 281.3 to 360.3 transfers/s.

TLS 1.3 · Throughput changed by -0.3% and peak RAM by +0.4% in Blood 0.4.0 compared with 0.3.0. Throughput for 0.4.0 ranged from 179.3 to 217.2 transfers/s.

| Blood 0.4.0 variant | TCP/s | TLS/s |
| --- | ---: | ---: |
| Default SQL template | 313.5 | 196.7 |
| SQL template with inline BLOB | 180.0 | 199.0 |
| Changing parameter | 333.0 | 214.9 |
| Changing parameter with scalar_blob | 365.2 | 220.5 |
| Reused constant parameter | 399.5 | 223.6 |

Sending the BLOB separately over Local TCP increased median throughput by 74.2% compared with including it in the command in the same 0.4.0 build. It was faster in 8 of 8 rounds. The server recorded a median of 110 long data commands per process for Blood, 109 for Node.js, and 0 for Rust, including warm-up.

Sending the BLOB separately over TLS 1.3 reduced median throughput by 1.1% compared with including it in the command in the same 0.4.0 build. It was faster in 3 of 8 rounds. The server recorded a median of 110 long data commands per process for Blood, 109 for Node.js, and 0 for Rust, including warm-up.

On TCP, sending the BLOB separately avoids building a single large command. On TLS, both variants are split into encrypted records. Measure both approaches with your application data and network. Set `long_data_threshold = 0` to disable separate transfers.

## Operations per second

### Local TCP

| Scenario | Blood 0.4.0 | Node.js | Rust |
| --- | ---: | ---: | ---: |
| Connect and close | 1,575 | 753 | 875 |
| Pool checkout, read and reset | 3,495 | 2,361 | 2,799 |
| PING | 23,859 | 20,839 | 11,414 |
| Cached SELECT | 20,009 | 15,197 | 11,168 |
| Uncached SELECT | 8,498 | 8,282 | 4,818 |
| Primary key lookup | 14,060 | 11,429 | 8,085 |
| Read 1,000 rows | 2,056 | 1,830 | 1,752 |
| Transfer 64 KiB | 4,249 | 3,344 | 3,504 |
| Reads with 1 worker | 18,972 | 16,700 | 11,323 |
| Reads with 2 workers | 39,192 | 36,011 | 19,619 |
| Reads with 4 workers | 59,182 | 38,872 | 36,326 |
| Reads with 8 workers | 75,468 | 38,634 | 44,474 |

### TLS 1.3

| Scenario | Blood 0.4.0 | Node.js | Rust |
| --- | ---: | ---: | ---: |
| Connect and close | 293 | 161 | 177 |
| Pool checkout, read and reset | 3,152 | 1,941 | 4,980 |
| PING | 24,479 | 15,364 | 27,463 |
| Cached SELECT | 18,558 | 12,013 | 19,483 |
| Uncached SELECT | 7,065 | 6,687 | 8,375 |
| Primary key lookup | 12,208 | 9,576 | 12,464 |
| Read 1,000 rows | 1,899 | 1,754 | 1,675 |
| Transfer 64 KiB | 2,634 | 2,177 | 2,562 |
| Reads with 1 worker | 19,002 | 12,160 | 18,686 |
| Reads with 2 workers | 34,466 | 23,634 | 33,416 |
| Reads with 4 workers | 53,997 | 26,286 | 55,534 |
| Reads with 8 workers | 67,337 | 26,484 | 71,932 |

Medians from 3 rounds. Reading and checking 1,000 rows counts as one operation. The reference clients used native accounts.

### Authentication in Blood

| Account | TCP connections/s | TCP p95 (ms) | TLS connections/s | TLS p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| Blood · native | 1,575.0 | 0.89 | 292.9 | 3.76 |
| Blood · Ed25519 | 1,323.4 | 1.03 | 270.7 | 4.17 |
| Blood · PARSEC | 759.6 | 1.59 | 230.0 | 4.86 |

## Ten-minute stability test

Ten processes each verified 600,000 reads, for a total of 6,000,000 reads. The server recorded 6,029,830 prepared executions, 3,000 commits, and 3,000 rollbacks with no aborted clients or connections. The clients also verified 600 binary transfers of 1 MiB each. Server memory peaked at 124.96 MiB.

| Process | Transport | Median RAM | Peak RAM | Private, minute 2 | Private, minute 10 | Private Δ |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Blood · native | Local TCP | 8.21 | 11.28 | 13.61 | 13.60 | -0.02 |
| Blood · Ed25519 | Local TCP | 8.34 | 11.41 | 13.65 | 13.65 | 0.00 |
| Blood · PARSEC | Local TCP | 8.53 | 11.59 | 13.69 | 13.68 | -0.02 |
| Node.js | Local TCP | 62.95 | 75.32 | 34.81 | 37.49 | +2.67 |
| Rust | Local TCP | 36.77 | 38.77 | 51.15 | 54.33 | +3.18 |
| Blood · native | TLS 1.3 | 9.39 | 12.44 | 18.12 | 18.09 | -0.03 |
| Blood · Ed25519 | TLS 1.3 | 9.32 | 12.37 | 18.05 | 18.02 | -0.03 |
| Blood · PARSEC | TLS 1.3 | 9.32 | 12.38 | 17.97 | 18.01 | +0.04 |
| Node.js | TLS 1.3 | 68.05 | 82.68 | 80.27 | 73.46 | -6.81 |
| Rust | TLS 1.3 | 39.84 | 41.83 | 54.05 | 57.16 | +3.11 |

All memory measurements are in MiB. The private memory columns use the median committed private memory for each indicated minute. The test ran at a fixed rate. A ten-minute observation cannot rule out a slow memory leak.

## Pool memory after one 1 MiB transfer per session

| Transport | Sessions | Active buffers | Idle buffers | Active RAM | Idle RAM |
| --- | ---: | ---: | ---: | ---: | ---: |
| Local TCP | 1 | 1.06 | 0.00 | 7.51 | 6.45 |
| Local TCP | 8 | 8.50 | 0.00 | 13.74 | 5.21 |
| Local TCP | 16 | 17.00 | 0.00 | 22.27 | 5.23 |
| TLS 1.3 | 1 | 1.06 | 0.00 | 6.95 | 5.91 |
| TLS 1.3 | 8 | 8.50 | 0.00 | 14.51 | 6.25 |
| TLS 1.3 | 16 | 17.00 | 0.00 | 23.19 | 6.68 |

## Private memory and Windows resources

| Process | Transport | RAM | Private RAM | Committed | CPU (s) | Handles |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Blood · native | TCP | 8.21 | 3.41 | 13.61 | 24.86 | 118.0 → 117.0 |
| Blood · Ed25519 | TCP | 8.34 | 3.44 | 13.65 | 24.19 | 118.0 → 117.0 |
| Blood · PARSEC | TCP | 8.53 | 3.48 | 13.69 | 37.13 | 122.0 → 121.0 |
| Node.js | TCP | 62.95 | 31.73 | 38.31 | 20.86 | 228.0 → 226.0 |
| Rust | TCP | 36.77 | 30.89 | 54.26 | 45.58 | 106.0 → 105.0 |
| Blood · native | TLS | 9.39 | 3.84 | 18.12 | 26.59 | 122.0 → 121.0 |
| Blood · Ed25519 | TLS | 9.32 | 3.76 | 18.05 | 44.45 | 122.0 → 121.0 |
| Blood · PARSEC | TLS | 9.32 | 3.77 | 18.01 | 26.25 | 122.0 → 121.0 |
| Node.js | TLS | 68.05 | 34.52 | 73.07 | 33.88 | 249.0 → 247.0 |
| Rust | TLS | 39.84 | 32.79 | 57.13 | 22.36 | 107.0 → 106.0 |

RAM is total resident process memory, including shared pages. Private RAM counts resident pages unique to the process. Committed private memory can include nonresident pages. These are medians in MiB. The columns overlap and should be read separately.

CPU shows processor seconds across all threads of each client during the ten-minute test. The final column compares the median handle counts in minutes 2 and 10. Handles include other Windows resources as well as sockets.

## Repeated connections without retries

Of 6,500 attempts, 6,500 succeeded. The server counts exclude control connections. Timings include each attempt, successful or otherwise.

| Client | Transport | Successful | Server count | p95 (ms) | Max (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Blood · native | Local TCP | 1,000 / 1,000 | 1,000 | 0.90 | 1.26 |
| Blood · native | TLS 1.3 | 300 / 300 | 300 | 4.34 | 4.70 |
| Blood · Ed25519 | Local TCP | 1,000 / 1,000 | 1,000 | 1.24 | 1.89 |
| Blood · Ed25519 | TLS 1.3 | 300 / 300 | 300 | 4.46 | 4.87 |
| Blood · PARSEC | Local TCP | 1,000 / 1,000 | 1,000 | 1.89 | 22.88 |
| Blood · PARSEC | TLS 1.3 | 300 / 300 | 300 | 5.34 | 5.90 |
| Node.js | Local TCP | 1,000 / 1,000 | 1,000 | 1.85 | 4.05 |
| Node.js | TLS 1.3 | 300 / 300 | 300 | 6.77 | 7.92 |
| Rust | Local TCP | 1,000 / 1,000 | 1,000 | 1.67 | 5.19 |
| Rust | TLS 1.3 | 300 / 300 | 300 | 6.52 | 7.50 |

### Why the earlier test showed 91 connections per second

In the 0.2.0 series, some Windows TCP connections waited nearly 15 ms for the socket to become writable. In a separate test of 100 cycles, connecting took 500.3 of 563.5 ms. Session initialization took a total of 16.8 ms.

MariaDB sends the first message. Since 0.2.1, the Windows driver waits up to 5 ms for that greeting before checking connection status. Across three new rounds, 0.4.0 achieved a median of 1,575 TCP cycles/s. The historical measurements came from a separate series.

In the original 1 MiB TCP test, Node.js reached 258.0 transfers/s and Blood 0.2.0 reached 179.6. Blood then included the block in the execute command. Changing only the transfer method in 0.4.0 gave medians of 180.0 transfers/s inline and 313.5 with separate transfers. The effect differed over TLS. See the 1 MiB transfer comparison.

## Compatibility and recovery

| MariaDB | Tests passed | Live subset | Separate probes |
| --- | ---: | ---: | ---: |
| 10.11.14 | 76 | 54 | 4 |
| 11.4.5 | 76 | 54 | 4 |
| 12.1.2 | 77 | 55 | 6 |

| Scenario | Recoveries | Median (ms) | p95 (ms) |
| --- | ---: | ---: | ---: |
| Expired session · Local TCP | 10 | 2.16 | 2.68 |
| Command timeout · Local TCP | 10 | 1.89 | 2.06 |
| Expired session · TLS 1.3 | 10 | 4.95 | 5.95 |
| Command timeout · TLS 1.3 | 10 | 4.82 | 5.55 |

All 77 tests on MariaDB 12.1.2 also passed with `guard` and `guard=underflow`. After the COMMIT reply was lost, a separate observer saw one update. Verify the effect on a new session before retrying. See the [driver tests](blood/TESTING.md) and [measurement methods](README.md). The [Blood 0.0.28 maintainers](https://github.com/anomalyco/blood/blob/v0.0.28/README.md) advise against production use of their unaudited cryptography and TLS.
