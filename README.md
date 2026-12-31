# blood-mariadb 0.4.0

A MariaDB client and `sql.Db` adapter written in Blood. [Getting started](GUIDE.md) · [Operations](OPERATIONS.md) · [Testing](TESTING.md) · [Benchmark results](https://github.com/ciprianpentelescu/blood-mariadb/blob/validation-0.4.0/RESULTS.md)

The driver speaks MariaDB's binary protocol directly over TCP. Its only package
dependencies are Blood's `sql`, `tls` and `tls.io`. It uses no FFI, subprocesses,
JavaScript runtime or external database client library. The included
[example](example/main.blood) is a separate consumer of the driver.

**Experimental.** Blood 0.0.28 and its [TLS implementation](https://github.com/anomalyco/blood/tree/v0.0.28/pkg/tls)
are early and unaudited. Use this adapter for development and interoperability
testing. The [Blood security warning](https://github.com/anomalyco/blood/blob/v0.0.28/README.md) applies to cryptography and TLS. Do not deploy this version in production.

## Upgrading from 0.3.0

- Managed transactions now reject unsupported statement prefixes **before**
  preparation. Once rejected, the transaction must roll back. Move schema
  changes to a separate migration step outside the transaction.
- Treat transaction IDs as opaque and session-local. The initial counter
  offset varies with the server greeting. Never persist an ID across leases
  or use it to identify an application request.
- Existing `Pool.open(config, capacity)` calls keep immediate Busy behavior.
  Opt into queueing, retirement and a single acquisition deadline with
  `Pool.open_with`. No application statement is retried.
- A custom implementation of `mariadb.Session` must also implement
  `rollback_only()` and `execution_uncertain()`. `Stats` gains fields.
  The public `sql.Db` interface is unchanged.

## Start here

Use Blood 0.0.28, Git and Blood's native build toolchain. The workspace pins the
compiler and `package.lock` pins the three dependencies. Run from this directory.

```sh
blood pkg fetch
blood check
blood lint
blood test --engine vm --skip-tag live
blood build example.main --release -o maria-probe.exe
```

Set `MARIADB_USER`, `MARIADB_PASSWORD` and `MARIADB_DATABASE` in the environment
of the probe. `MARIADB_HOST` defaults to 127.0.0.1 and `MARIADB_PORT` defaults to
3306. Use a dedicated test account. `blood run example.main` runs the example
from source. It checks PING and a read-only parameterized SELECT.

For your own application, put the driver and the app in the same Blood workspace.
The example's [manifest](example/package.blood) shows the required direct
dependencies and capabilities. The library lives in the root package named
`mariadb`. The workspace's `example` member can be omitted from a consumer.

## One persistent session

With `std.sys.Host` provided at the application root, and `user`, `password`
and `database` supplied by the caller, a local query looks like this.

```blood
let cfg = mariadb.Config { user, password, database }
provide { mariadb.Local, mariadb.Open(cfg) } {
    let count = sql.scalar<i64>(
        "SELECT COUNT(*) FROM customers WHERE city = ?",
        [sql.text("San José")],
    )?
    let id = mariadb.Session.server_id()
}
```

Use `@derive(sql.Row)` with `sql.query_one<T>` or `sql.query_as<T>` for named
columns. `sql.exec` reports affected rows. `sql.returning_one<T>` and
`sql.returning_all<T>` work with supported MariaDB RETURNING statements.
Use `?` for positional values or Blood's `sql"..."` templates. The adapter sends
types and values separately with prepared statements. Identifiers need separate
validation or SQL builder support.

The `mariadb.Session` service exposes `ping()`, `server_id()`, `server_version()`,
`last_insert_id()`, `cached_statements()` and `last_error()`. Read the insert ID
immediately after a successful insert. `is_broken()`, `commit_uncertain()`,
`execution_uncertain()`, `rollback_only()` and `buffer_capacity()` expose connection health, operation state and buffer capacity.
The latest server error retains its
numeric code and SQLSTATE. A new command clears the diagnostic.

For direct socket ownership, `mariadb.connect(cfg)?` returns a linear
`mariadb.Conn`. Register `defer mariadb.Conn.close(move conn)` immediately.
`Open` and `Checkout` manage lifetime automatically.

## Authentication

Set `Config.auth` explicitly when using a modern account. The example, pool
probe and load client accept the corresponding `MARIADB_AUTH` environment value.

| Configuration | Environment | Account plugin |
| --- | --- | --- |
| `.Native` (default) | `native` or `mysql_native_password` | mysql_native_password |
| `.Ed25519` | `ed25519` | [ed25519](https://mariadb.com/docs/server/reference/plugins/authentication-plugins/authentication-plugin-ed25519) |
| `.Parsec` | `parsec` | [PARSEC](https://mariadb.com/docs/server/reference/plugins/authentication-plugins/authentication-plugin-parsec), available since MariaDB 11.6 |

The driver expects a protocol 4.1 native greeting. For a modern account it
sends an empty initial response and requires a matching account-specific
challenge. It refuses an early OK or a switch to an unexpected plugin.
Authentication failure ends the connection. The driver never silently tries
another method or sends the password as clear text.

Blood 0.0.28's public signing function requires a 32-byte seed. This version
therefore supports ed25519 passwords of **exactly 32 UTF-8 bytes**. Other
lengths return `sql.Error.Usage` before connecting. No padding or truncation
is performed. PARSEC supports nonempty passwords of other lengths, PBKDF2
with SHA-512 and work factors 0 through 8 (1,024 to 262,144 rounds). Larger
factors are rejected before key derivation. All crypto operations use the Blood
standard library. Key buffers are wiped on exit. The caller still owns the
configured password. An absolute deadline can detect an overrun after a
synchronous key derivation completes.

## Network and TLS

| Configuration | Transport |
| --- | --- |
| `.Loopback` with `mariadb.Local` | Plain TCP, restricted to 127.0.0.1, ::1 or localhost |
| `.SystemTls` with `mariadb.ExperimentalTls` | TLS 1.3 with system trust anchors |
| `.TlsPem(pem)` with `mariadb.ExperimentalTls` | TLS 1.3 with the supplied PEM trust anchors |

For TLS use the DNS name or IP from the certificate's subject alternative names.
The example accepts a PEM file path in `MARIADB_CA_FILE`. The library takes its
contents. For a remote host the example selects system trust if no file is
supplied. TLS failures abort login. There is no plaintext retry or insecure
certificate override.

```blood
let cfg = mariadb.Config {
    user, password, database,
    host: "db.example.org",
    security: .TlsPem(ca_pem),
}
provide { mariadb.ExperimentalTls, mariadb.Open(cfg) } {
    mariadb.Session.ping()?
}
```

On Windows the client starts a nonblocking connection and gives the server's
initial greeting up to 5 ms to signal readiness. An earlier greeting wakes
the client immediately. It then verifies write readiness and calls
`std.sys.Net.connect_finish` to check the socket error. A late greeting is
read under the same connection deadline. This also covers a peer that
accepts TCP and never sends its greeting. Other systems retain the standard
timed connect path.

## Command deadlines

`connect_ms` includes the server greeting, authentication and session
initialization. `timeout_ms` is an absolute client budget for a command,
including its packets. Blocking DNS or synchronous computation can finish
after the nominal budget. Timeouts are not hard real-time guarantees.

Set `Config.statement_ms` to a positive number (at most 86,400,000) to
request a server-side [max_statement_time](https://mariadb.com/docs/server/ha-and-performance/optimization-and-tuning/query-optimizations/aborting-statements).
Zero, the default, leaves the current server setting alone. The driver
initializes each new or reset session with the smaller positive value if
MariaDB already has a limit. Use a smaller server time than the client timeout
to leave room for the error reply. MariaDB checks its timer periodically.
This setting is a session default and can be changed explicitly by SQL.

A complete MariaDB timeout error (1969) permits continued use after a
status check. A local timeout with an incomplete response retires the
socket. Other server errors such as a deadlock or an InnoDB lock timeout
inside a transaction can also require discarding the connection.

## Transactions

```blood
sql.tx(|mut tx: sql.Tx| -> () {
    let id = tx.id()
    provide { sql.InTx(id) } {
        let _ = sql.exec("INSERT INTO jobs(label) VALUES (?)", [sql.text("new")])?
    }
})?
```

Successful completion commits. A propagated error requests rollback. Use
InnoDB and `sql.savepoint` under `sql.InTx` for partial rollback.
ReadOnly and Immediate use READ ONLY and READ WRITE. Exclusive is unsupported.
Batch operations run sequentially and need an explicit transaction for atomicity.
Both commit and rollback request AND NO CHAIN NO RELEASE to override
[completion_type](https://mariadb.com/docs/server/reference/sql-statements/transactions/commit).

MariaDB can [commit before executing a DDL statement](https://mariadb.com/docs/server/reference/sql-statements/transactions/sql-statements-that-cause-an-implicit-commit),
even when the statement fails. The managed scope accepts SELECT, INSERT,
UPDATE, DELETE, REPLACE, WITH, SHOW, DESCRIBE, EXPLAIN, SAVEPOINT,
ROLLBACK TO and RELEASE SAVEPOINT. Ordinary leading block comments are
permitted. Executable, nested or unterminated leading comments and line
comments are refused. This deliberately conservative check also rejects
SET, CALL, raw transaction boundaries and temporary DDL in a managed scope.
A refusal returns `sql.Error.Transaction` and sets `rollback_only()`.
Catching the error will not let a subsequent commit succeed. Outside a
managed transaction, use one trusted statement at a time. This keyword
check is not a SQL parser, authorization check, or guarantee that a function
cannot cause side effects. Keep SQL text under application control.

A status mismatch retires the session. A complete ERR packet has no
status flags. After an otherwise recoverable server error in a transaction,
the driver checks them with PING before sending another command.

If a COMMIT loses its response, `mariadb.Session.commit_uncertain()` stays
true and the socket is retired. Inspect the flag in the same `Open` or
`Checkout` block while handling the error. The equivalent direct call is
`conn.commit_uncertain()`. A broken connection rejects subsequent operations.
Closing it cannot reverse a COMMIT that already reached MariaDB. Use a unique
operation ID and check the authoritative database from a new session before
retrying. A false flag is specific to explicit COMMIT attempts and makes no
guarantee about autocommit writes or DDL. There is no automatic replay.

If the driver began sending COM_STMT_EXECUTE and no final response was
decoded, `execution_uncertain()` stays true on the broken session. This
conservative signal includes queries and autocommit writes. A local bind
error or interrupted long-data upload before execute does not set it.
A valid server error is a conclusive reply, not proof of rollback. A failed
statement close after a confirmed write retires the socket without replacing
the successful result. Check the flags in the original scope immediately.
The [executable request-key example](request_tests.blood) uses one
transaction for a unique request record and its effect and rejects a key
reused with different parameters. The application supplies this policy.

## Pool

```blood
provide { mariadb.Local } {
    let pool = mariadb.Pool.open(cfg, 4)?
    defer mariadb.Pool.close(move pool)
    provide { mariadb.Checkout(pool) } {
        mariadb.Session.ping()?
    }
    let stats = pool.stats()
}
```

A checkout holds one physical connection through the block. The pool opens
connections lazily, requires a selected database and returns `sql.Error.Busy`
at capacity. The limit is 1–1024. Share a pool across scoped tasks and use a
separate checkout in each task. Keep the same TLS provider alive throughout
the pool's lifetime. Idle connections are pinged before reuse. Check-in resets
server state, restores the schema and utf8mb4 and clears prepared handles.
Sessions with unfinished transactions, failed resets or protocol failures are
discarded. `pool.stats()` reports capacity, open, idle and discarded counts.

### Bounded checkout and shutdown

```blood
let options = mariadb.PoolOptions {
    acquire_ms: 2500, max_waiters: 16,
    max_idle_ms: 60000, max_lifetime_ms: 900000,
}
let pool = mariadb.Pool.open_with(cfg, 4, options)?
defer mariadb.Pool.close(move pool)
provide { mariadb.Checkout(pool) } {
    let count = sql.scalar<i64>("SELECT 42", [])?
    assert count == 42
}
let stats = pool.stats()
let counters = pool.counters()
let retired = pool.prune()
pool.drain()
```

These example values are workload choices. All limits are per pool.
An acquisition budget of zero uses the original immediate rejection at
capacity. A positive budget (up to 24 h) spans FIFO waiting, any idle PING
and opening a replacement, subject to the normal per-operation bounds.
The deadline ends at delivery of the lease. `max_waiters` defaults to 64
and accepts 0–4096. Zero prevents waiting even with a deadline. An excess
caller gets Busy. A waiter at its deadline gets Timeout. A closed queue
or cancellation returns Connection. An available slot belongs to the queue
head, even while that task is waking up. Waiting and network I/O take place
outside the inventory mutex. Never acquire a second lease while holding
the only slot in a waiting pool.

Idle and lifetime limits default to zero (disabled) and accept up to
31,536,000,000 ms. Idle age starts at check-in after a reset, and lifetime
starts after the handshake. Age is checked on reuse and lifetime on return.
No timer interrupts an active borrower. `prune()` removes expired idle
sessions immediately and returns their count. There is no background reaper.
`drain()` permanently closes admission, wakes waiting callers and closes
idle sockets. Existing leases can finish, then close on return. Stop the
application's intake and join its workers before the final `Pool.close`.

| Snapshot | Meaning |
| --- | --- |
| `stats().capacity`, `open`, `idle` | Limit, occupied physical slots including opens in progress, and idle sessions |
| `stats().waiting`, `draining` | Unassigned requests and admission state |
| `stats().busy`, `timeouts` | Saturation rejections and expired acquisitions, excluding SQL timeouts |
| `stats().discarded` | Stale, broken, unresettable or unfinished sessions |
| `counters().created`, `reused` | Delivered new and reused connections |
| `counters().peak_open`, `peak_waiting`, `queued` | High water marks and cumulative FIFO entries |
| `counters().expired`, `drained` | Planned retirements by age and shutdown |
| `counters().failed` | Other failures while obtaining a socket, including failed logins |

Counters are per pool and process. Two separate calls can observe different
instants. Monitor checkout errors and query errors separately. A broken
connection is never returned to the next borrower.

## Binary parameters and results

The driver validates all values and their combined encoded size before
transmitting the first BLOB chunk. Binary parameters at or above
`long_data_threshold` (default 262144) use
[COM_STMT_SEND_LONG_DATA](https://mariadb.com/docs/server/reference/clientserver-protocol/3-binary-protocol-prepared-statements/com_stmt_send_long_data)
in chunks of up to 1 MiB per parameter. The final execution carries types,
null bits and remaining inline values. Zero disables separate transfers.
The input must be available in memory. Chunking does not lift `max_bytes`
or the server's `max_allowed_packet` limit.

Reuse a statement for repeated queries. With an owned `std.bytes.Bytes`
buffer called `data`, both the parameter and the result can change hands
without a conversion copy.

```blood
let stmt = sql"SELECT CAST(? AS BINARY)".prepare()?
let params = [mariadb.owned_blob(move data)]
let echo = mariadb.scalar_blob(stmt, params)?
```

Use `sql.bytes(data)` to retain the original value. `scalar_blob` consumes
one already decoded result, checking that it has exactly one non-NULL binary
column and exactly one row. An empty result gives `NotFound`. A wrong shape
or type gives `Decode`. It also works in a `sql.InTx` scope. The standard
`stmt.scalar<Vec<u8>>(params)` path remains available.

## Values and bounds

| MariaDB value | Blood result |
| --- | --- |
| Signed integers, YEAR and unsigned integers through i64.MAX | `sql.Val.Int` |
| Larger BIGINT UNSIGNED and exact DECIMAL | `sql.Val.Text` |
| FLOAT and DOUBLE | `sql.Val.Real` |
| UTF-8 strings and character large objects | `sql.Val.Text` |
| Binary strings, BLOB, BIT and GEOMETRY | `sql.Val.Bytes` |
| DATE, DATETIME, TIMESTAMP and TIME | Text in server session time, with declared fractional precision |
| NULL | `sql.Val.Null` or a typed `Option` |

Input supports Null, Bool, Int, finite Real, Text and Bytes. The dialect is
`sql.Dialect.Mysql`. Static SQL templates with a nonzero statement ID reuse
prepared handles. Exact SQL must match. Dynamic statements with ID zero run
uncached. `cache_size` defaults to 16, supports 0–256, and 0 disables the cache.
The driver conservatively clears cached handles before statements outside
ordinary SELECT, INSERT, UPDATE, DELETE and REPLACE.

Defaults are `connect_ms = 5000`, `timeout_ms = 15000`, `max_bytes = 33554432`,
`max_rows = 100000`, `max_cells = 1048576` and `retain_bytes = 2097152`.
The connect budget includes the handshake. Blocking system
DNS resolution may outlive that budget. Results are buffered. Each response
has a byte budget and at most 4096 columns. The row cap is also bounded by
`min(max_cells, max_bytes / 32) / column_count`, including NULL fields.
An excessive local bind returns Usage without sending any long data. A
response exceeding a budget returns Decode and retires the socket.
The receive buffer is released after a completed operation when its
capacity exceeds `min(retain_bytes, max_bytes)`, and on check-in when it
exceeds the smaller of this value and 64 KiB. Zero disables retention.
`Session.buffer_capacity()` and `pool.idle_buffer_bytes()` report the current
receive capacity and its sum across idle sessions. These bounds exclude
result storage, allocator overhead, the TLS implementation and OS buffers.
Configure MariaDB's max_allowed_packet for
large values. The client handles multi-frame packets and sequence wraparound.

The driver supports one result set per statement. Multi-statement scripts,
`sql.exec_script`, LOCAL INFILE, stored procedures with multiple result sets,
streaming cursors and additional authentication plugins are outside this release.
A failed write may have reached the server. Verify its outcome before retrying.
The driver never replays application statements automatically.

See [verification](TESTING.md) for the test matrix and reproduction steps.
Protocol references include MariaDB's [connection handshake](https://mariadb.com/docs/server/reference/clientserver-protocol/1-connecting/connection),
[preparation](https://mariadb.com/docs/server/reference/clientserver-protocol/3-binary-protocol-prepared-statements/com_stmt_prepare),
[execution](https://mariadb.com/docs/server/reference/clientserver-protocol/3-binary-protocol-prepared-statements/com_stmt_execute)
and [binary result rows](https://mariadb.com/docs/server/reference/clientserver-protocol/4-server-response-packets/resultset-row).

## Benchmarks

The optional [loadtest workspace member](loadtest/README.md) runs local speed,
memory, recovery and sustained-load checks using the driver directly from
Blood. It emits CSV. [poolsize](poolsize/README.md) measures the client with up to 64 open sessions.
The driver has no dependency on the benchmark clients.
