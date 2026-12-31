# MariaDB 0.4.0 for Blood 0.0.28

This driver connects directly to MariaDB over TCP. It is written entirely in
Blood and supports `sql.exec`, `sql.query_as`, `sql.scalar`, and `sql.tx`.

**Use this release for development and isolated testing.** The
[Blood 0.0.28 maintainers](https://github.com/anomalyco/blood/blob/v0.0.28/README.md)
warn that the cryptography and TLS implementations are unaudited and advise
against using them in production.

## Changes in 0.4.0

- Managed transactions reject schema changes and manual transaction control.
  Run schema migrations separately.
- `Pool.open` still returns `Busy` immediately at capacity. `Pool.open_with`
  adds a bounded queue, session expiration, and graceful shutdown with `drain()`.
- `Config.statement_ms` requests a server-side statement timeout. The default
  of zero preserves the MariaDB setting.
- Check `execution_uncertain()` after a write and `commit_uncertain()` after
  a commit if the response was lost.

The [operations guide](OPERATIONS.md) covers configuration, error handling,
duplicate write prevention, and pool monitoring.

## Build the driver and connection probe

Install Blood 0.0.28, Git, and a compatible native toolchain. With those
tools on your PATH, run the following commands in the project directory.

```powershell
blood pkg fetch
blood check --frozen
blood lint
blood test --engine vm --skip-tag live
blood build example.main --release -o maria-probe.exe
```

## Check a connection on Windows

The probe sends PING and runs a read-only SELECT with a bound value of 42.
It leaves the schema and application data unchanged.

Open PowerShell in the directory containing `maria-probe.exe`. Replace
`my_database` with your test database name. Enter the test account's
credentials when prompted.

```powershell
$env:MARIADB_HOST = '127.0.0.1'
$env:MARIADB_PORT = '3306'
$env:MARIADB_DATABASE = 'my_database'
$env:MARIADB_AUTH = 'native'
$account = Get-Credential -Message 'Enter your MariaDB test credentials'
$env:MARIADB_USER = $account.UserName
$env:MARIADB_PASSWORD = $account.GetNetworkCredential().Password
try {
    .\maria-probe.exe
} finally {
    $env:MARIADB_PASSWORD = $null
    $account = $null
}
```

On success, the program prints the MariaDB version, database name, connection
ID, and the value 42. The password is present in the process environment
during the check. Keep it out of source files and version control.

For a remote test server, set `MARIADB_HOST` to a hostname covered by its
certificate. The probe requires TLS 1.3 and verifies the certificate. If you
use a private certificate authority, set `MARIADB_CA_FILE` to the path of its
PEM file before running the probe. In Blood code, `.TlsPem` takes the contents
of that file. Plain TCP is limited to `127.0.0.1`, `localhost`, and `::1`.

## Choose an authentication method

Set `Config.auth` to match the MariaDB account. The probe and benchmark
clients also read `MARIADB_AUTH`. The driver uses only the selected method.
Use a separate test account for each method.

| `MARIADB_AUTH` | `Config.auth` | Requirements |
| --- | --- | --- |
| `native` | `.Native` | Default for accounts using `mysql_native_password` |
| `ed25519` | `.Ed25519` | The [ed25519 plugin](https://mariadb.com/docs/server/reference/plugins/authentication-plugins/authentication-plugin-ed25519) and a password of exactly 32 UTF-8 bytes |
| `parsec` | `.Parsec` | The [PARSEC plugin](https://mariadb.com/docs/server/reference/plugins/authentication-plugins/authentication-plugin-parsec), available since MariaDB 11.6, and a nonempty password |

The 32-byte restriction comes from the signing API in this version of Blood.
A character can occupy multiple UTF-8 bytes. The driver rejects other lengths
without modifying the password. We also verified PARSEC with a 37-byte password
on MariaDB 12.1.2. The client accepts PARSEC iteration factors from 0 through
8 and rejects higher values before deriving a key.

## Read a row in an application

The [complete example](example/main.blood) reads its settings from the
environment. For a table named `customers`, first declare a row type.

```blood
@derive(sql.Row)
struct Customer { id: i64, name: str }
```

With `std.sys.Host` available and `user`, `password`, and `database` set, read
a single row by ID.

```blood
let cfg = mariadb.Config { user, password, database }
provide { mariadb.Local, mariadb.Open(cfg) } {
    let customer = sql.query_one<Customer>(
        "SELECT id, name FROM customers WHERE id = ?",
        [sql.int(42)],
    )?
}
```

The connection stays open until the `provide` block ends. For concurrent
requests, create one pool with `mariadb.Pool.open` and use a separate
`mariadb.Checkout` for each request. Send parameters separately from SQL text.

The [reference](README.md) explains transactions, limits, and data types.
See [testing instructions](TESTING.md) to run checks on a disposable server.

## Recover from an interrupted transaction

Read `mariadb.Session.commit_uncertain()` inside the current `Open` or
`Checkout` block immediately after the failure. If you own the connection
directly, use `conn.commit_uncertain()`. A true value means that the server
may already have committed the change. Leave the session and look up the
operation on a new connection using a unique key assigned before the
transaction. Retry only when the application state allows it. The driver
never retries writes automatically.

This flag covers explicit COMMIT attempts only. A false value does not
guarantee that MariaDB rolled back an autocommit write or a schema change.
If `Session.is_broken()` is true, leave the session. The pool discards it
when the block exits.

For a command with no final reply, `execution_uncertain()` indicates that
execution may have reached the server. Even a complete error reply can
accompany partial changes. Check the effect of a write before retrying it.

## Transfer BLOBs and manage memory

For a series of different files, prepare the statement once per session.
If you can transfer ownership of a `std.bytes.Bytes` value named `payload`,
you can avoid copies when binding the parameter and extracting the result.

```blood
let stmt = sql"SELECT CAST(? AS BINARY)".prepare()?
let params = [mariadb.owned_blob(move payload)]
let result = mariadb.scalar_blob(stmt, params)?
```

Use `sql.bytes(payload)` when the application still needs the input.
`scalar_blob` requires exactly one row with a single non-NULL binary column.
By default, the driver sends values of 256 KiB or more in chunks of up to
1 MiB. Set `long_data_threshold = 0` to disable separate transfers for
compatibility. Both the input and the result must fit in memory even when
the driver sends data in chunks.

| `Config` field | Default | Scope |
| --- | ---: | --- |
| `max_bytes` | 32 MiB | Logical size of the request and, separately, the response, including protocol metadata |
| `max_rows` | 100,000 | Rows in one result |
| `max_cells` | 1,048,576 | Values in one result, including NULL positions |
| `retain_bytes` | 2 MiB | Receive buffer capacity retained after a command. Zero requests release of the buffer. |

On return to the pool, the limit drops to at most 64 KiB per connection.
`Session.buffer_capacity()` reports the current capacity.
`pool.idle_buffer_bytes()` totals the capacities of available sessions.
Measure process memory separately. These counters exclude results, stacks,
TLS memory, allocator overhead, and the database server.

## Measure speed, memory, and stability

The [load test client](loadtest/README.md) is written in Blood. Give it
a dedicated local database named `blood_test`. Run
`blood build loadtest.main --release -o maria-load.exe` to build the client.
It checks results and writes measurements as CSV.

Use `speed` for throughput, `memory` for individual scenarios, `soak` for
a sustained workload, and `recovery` for connection recovery. Measure process
memory with operating system counters. Enable `BLOOD_BENCH_WRITES=1` only
in a disposable database when testing writes to a persistent table.

The default soak lasts 10 minutes. With `BLOOD_BENCH_VARIANT=blobs`, it
also checks a different 1 MiB block every 10 seconds. The `pressure` mode
runs eight workers on two sessions. The `restart` mode requires a disposable
server and the coordination script in the separate validation package.

## Windows connection behavior since 0.2.1

When a Windows connection is pending, the driver waits up to 5 ms for the
server greeting. It checks the socket immediately if the greeting arrives
sooner. Otherwise it checks the socket at the end of that interval, then
continues waiting within the original `connect_ms` deadline. Certificate
verification, authentication, and character set selection remain active.
For repeated requests, reuse a persistent session or a pool to avoid
repeating the handshake.

The [pool size client](poolsize/README.md) measures memory with 0 to 64 open
sessions, both while the caller holds them and after they return to the pool.
