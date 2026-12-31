# Blood MariaDB 0.4.0 operations guide

**Use this driver for development and isolated testing.** The driver depends
on the cryptography and TLS implementations in Blood 0.0.28. The
[Blood maintainers](https://github.com/anomalyco/blood/blob/v0.0.28/README.md)
say those components are unaudited and advise against using them in production.
The local test results do not remove that limitation.

See the [getting started guide](GUIDE.md) for installation, authentication,
and a first SELECT. See [testing instructions](TESTING.md) to reproduce the
driver checks.

## 1. Configure a test instance

Use synthetic data and a dedicated account with access only to the test schema.
Keep one pool open for the lifetime of the service. Give each request a single
session through `Checkout`. This example uses a local connection and assumes
that `std.sys.Host` is available and `user`, `password`, and `database` are set.

```blood
let cfg = mariadb.Config {
    user, password, database,
    connect_ms: 1600,
    timeout_ms: 3000,
    statement_ms: 1500,
    max_bytes: 8388608,
    max_rows: 10000,
    max_cells: 100000,
    retain_bytes: 262144,
}
let options = mariadb.PoolOptions {
    acquire_ms: 2500,
    max_waiters: 16,
    max_idle_ms: 60000,
    max_lifetime_ms: 900000,
}
provide { mariadb.Local } {
    let pool = mariadb.Pool.open_with(cfg, 4, options)?
    defer mariadb.Pool.close(move pool)
    provide { mariadb.Checkout(pool) } {
        let v = sql.scalar<i64>("SELECT 42", [])?
        assert v == 42
    }
    let status = pool.stats()
    let counters = pool.counters()
    assert status.waiting == 0
    assert counters.created == 1
    pool.drain()
}
```

Treat these limits as starting values. Adjust them for query cost, server
capacity, and the application's response time target. Four processes with a
four-slot pool each can hold 16 connections in total. Reserve additional
capacity for monitoring and administration.

Select the account's authentication method. To test TLS, use
`mariadb.ExperimentalTls` with `.TlsPem(ca_pem)` or `.SystemTls`. The hostname
must match the certificate. The `.SystemTls` test supplied a local certificate
authority to the test process only. Verify the operating system's actual
trust store and remote connections in your target environment.

## 2. Set timeouts

| Setting | What the limit covers | Default |
| --- | --- | ---: |
| `PoolOptions.acquire_ms` | One deadline for waiting in the queue, PING, and opening a replacement session if needed | 0 |
| `Config.connect_ms` | Connection setup, including authentication and session initialization | 5,000 ms |
| `Config.timeout_ms` | One client command, including reading all response packets | 15,000 ms |
| `Config.statement_ms` | Execution time requested from MariaDB for each statement | 0 |

With `acquire_ms = 0`, a request gets `Busy` immediately when all slots are
occupied. Network operations keep their own time limits. With a positive
value, requests wait in the order they joined the queue. Setting
`max_waiters = 0` disables waiting at capacity. When a session becomes free,
the first waiter has priority even if another task reaches the pool before
that waiter resumes.

Avoid requesting a second session from a block that holds the only slot.
Reuse the current session and use `sql.savepoint` inside `sql.InTx` for a
partial rollback.

A positive `statement_ms` applies at connection time and after each reset.
The driver preserves stricter server limits. Zero leaves server policy
unchanged. Set the client timeout high enough to receive the server's reply.
[MariaDB checks elapsed time periodically](https://mariadb.com/docs/server/ha-and-performance/optimization-and-tuning/query-optimizations/aborting-statements),
so cancellation can take effect late. A blocking DNS lookup or a cryptographic
operation already in progress may also exceed the client deadline.

## 3. Respond to errors

Read the diagnostics inside the `Open` or `Checkout` block that received the
error, before sending another command. Log the request ID, transport, phase,
duration, error type, server code, and SQLSTATE. Omit passwords, sensitive
SQL text, and parameter values. `last_error()` exposes only the code and
SQLSTATE. A new command can clear the diagnostic.

| Condition | Recommended action |
| --- | --- |
| `Busy` before entering `Checkout` | Reduce concurrency or report that the service is busy. The driver has yet to execute the request. |
| `Timeout` while acquiring a session | Check occupancy, queue length, PING, and connection setup before changing the pool size. |
| `Timeout` with MariaDB code 1969 | The server interrupted the statement. In a transaction, propagate the error to trigger rollback. Check `is_broken()`. |
| `Timeout` with code 1205 in a transaction, or deadlock 1213 | The driver retires the session. Reassess the entire operation on a fresh session before retrying. |
| `rollback_only()` is true | The driver blocked an incompatible statement. Return an error from `sql.tx`, or call `rollback(id)` for a manually managed transaction. |
| `execution_uncertain()` is true | The execution request may have reached the server. If it could change data, verify the effect on a fresh session. |
| `commit_uncertain()` is true | The client lost the commit reply. Look up the operation key on the primary server before retrying. |
| `is_broken()` is true | Leave the session. The pool discards it on return. A close error after an acknowledged write preserves the result already received. |

Even a complete error reply may accompany partial changes. A false uncertainty
flag does not prove that the server rolled back every effect. The driver
never replays an application statement automatically.

## 4. Prevent duplicate writes

The [executable example](request_tests.blood) records a quantity against a
unique request key. Both tables use InnoDB. The tests cover a lost commit reply,
two simultaneous copies of the same request, and the same key used with a
different quantity.

1. Assign the key before starting the operation. Keep it across all attempts.
   In a multi-tenant application, include the authorized tenant identity in
   both the key and the payload checks.
2. In one transaction, insert the key and the operation parameters into a
   table with one relevant unique constraint. Then apply the change. Roll
   back the key record too if the operation fails.
3. On a duplicate key, read the record with `SELECT ... FOR UPDATE` and
   compare every field that affects the result. Reject mismatched data.
   If the data matches, return the recorded result without repeating the
   change.
4. After a lost reply, use the same key on a new session. A missing row on
   a lagging replica cannot establish that the operation failed. Keep the
   record for as long as a request can be retried.

If the response includes a generated ID, store it with the key so the
application can return the same ID. External effects need their own handling.
The database example does not guarantee exactly-once message delivery to
another service.

## 5. Separate transactions from schema changes

MariaDB can [commit before executing certain statements](https://mariadb.com/docs/server/reference/sql-statements/transactions/sql-statements-that-cause-an-implicit-commit)
even when the statement fails. In version 0.4.0, managed transactions accept
statements starting with `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE`,
`WITH`, `SHOW`, `DESCRIBE`, `EXPLAIN`, `SAVEPOINT`, `ROLLBACK TO`, and
`RELEASE SAVEPOINT`. Ordinary leading block comments are allowed. The driver
rejects leading line comments, executable or nested comments, and unknown
prefixes before preparing the statement.

Run schema changes separately. Create temporary tables before starting the
transaction. The first-keyword check helps prevent accidental misuse.
The application must still control the SQL text and bind parameters separately.
Use a transaction ID only on the current connection while that transaction
is active. Give application requests their own IDs across sessions.

## 6. Monitor the pool and shut down gracefully

- Read `pool.stats()` for `open`, `idle`, `waiting`, `busy`, `timeouts`,
  `discarded`, and `draining`. Open slots include in-progress connection
  reservations. The timeout counter covers acquisition. Measure SQL command
  duration separately.
- Use `pool.counters()` to track new and reused sessions, peak occupancy
  and queue depth, queued requests, failures, and planned retirements.
  Compare counter changes between samples.
- Measure resident process memory and committed private memory separately.
  Adding the two would double-count some pages. `idle_buffer_bytes()` covers
  only the SQL receive buffers of idle sessions. Result limits apply to an
  individual result, so measure total process memory independently.
- `max_idle_ms` and `max_lifetime_ms` default to disabled. The driver checks
  both on checkout and also checks total lifetime on return. Call
  `pool.prune()` to close expired idle sessions immediately. There is no
  background cleanup thread.
- At shutdown, stop accepting requests, call `pool.drain()`, wait for active
  workers to finish, then release the pool with `Pool.close(move pool)`.
  Draining is permanent. Requests that already have a connection can finish
  their transaction.

## 7. What the local tests leave open

Test the application, certificates, MariaDB roles, network delays, server
limits, and failover on the target infrastructure. Prepare a way to switch
back to the existing client. Controlled server restarts and ten minutes of
local load do not cover sudden power loss, replication failures, disk damage,
slow memory leaks, or an independent security audit.
