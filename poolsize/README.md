# Pool memory probe

Build with `blood build poolsize.main --release -o poolsize.exe` from the
workspace root. Use the same credentials and TLS settings as
[loadtest](../loadtest/README.md). The database must be `blood_test` on
loopback. Set `BLOOD_BENCH_SIZE` from 0 to 64. Use a fresh process for
each value. Zero creates a lazy pool with capacity one and no connections.

The probe reserves N sessions sequentially. On each one it checks the
transport and executes 16 prepared reads with different integer values.
It prints `held,N` and waits 2.5 seconds. It then verifies each connection
ID in reverse order, returns all N connections and checks the pool
counters. It prints `idle,N`, waits another 2.5 seconds, closes the pool
and prints `done`. Use a separate process to sample memory inside each
interval. The reserved phase includes the nested checkout stack. The idle
phase includes any memory retained by the allocator after this workload.
No concurrent requests run while either interval is sampled. This measures
one process including its runtime. Measure the server separately.

Set `BLOOD_BENCH_VARIANT=blobs` to also send and fully verify a 1 MiB echo
per checkout. In this mode `held_buffers` and `idle_buffers` contain the sum
of SQL receive buffer capacities in bytes, excluding the allocator, TLS
and results. The idle probe checks a maximum of 64 KiB per session.
