use mysql::{Conn, OptsBuilder, Pool, PoolConstraints, PoolOpts, SslOpts, prelude::*};
use std::{
    collections::HashSet,
    env,
    path::PathBuf,
    thread,
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const SELECT: &str = "SELECT CAST(? AS SIGNED)";

fn num(key: &str, default: u64, max: u64) -> Result<u64> {
    let v = env::var(key)
        .unwrap_or_else(|_| default.to_string())
        .parse::<u64>()?;
    if !(1..=max).contains(&v) {
        return Err("invalid range".into());
    }
    Ok(v)
}
fn link() -> &'static str {
    if env::var("BLOOD_BENCH_TLS").as_deref() == Ok("1") {
        "tls"
    } else {
        "tcp"
    }
}
fn options() -> Result<OptsBuilder> {
    if env::var("MARIADB_DATABASE")? != "blood_test" {
        return Err("test schema required".into());
    }
    let secure = link() == "tls";
    let mut opts = OptsBuilder::new()
        .ip_or_hostname(Some("127.0.0.1"))
        .user(Some(env::var("MARIADB_USER")?))
        .pass(Some(env::var("MARIADB_PASSWORD")?))
        .db_name(Some("blood_test"))
        .prefer_socket(false)
        .tcp_port(num("MARIADB_PORT", 3306, 65535)? as u16)
        .tcp_nodelay(true)
        .tcp_connect_timeout(Some(Duration::from_secs(5)))
        .read_timeout(Some(Duration::from_secs(15)))
        .write_timeout(Some(Duration::from_secs(15)))
        .stmt_cache_size(16usize);
    if secure {
        let path = PathBuf::from(env::var("MARIADB_CA_FILE")?);
        opts = opts.ssl_opts(SslOpts::default().with_root_cert_path(Some(path)));
    }
    Ok(opts)
}
fn pool(opts: &OptsBuilder, width: usize) -> Result<Pool> {
    let po = PoolOpts::new()
        .with_constraints(PoolConstraints::new(0, width).unwrap())
        .with_reset_connection(true)
        .with_check_health(true);
    Ok(Pool::new(opts.clone().pool_opts(po))?)
}
fn ns(t: Instant) -> u64 {
    t.elapsed().as_nanos() as u64
}
fn report(
    name: &str,
    round: u64,
    width: usize,
    elapsed: u64,
    mut samples: Vec<u64>,
    bytes: usize,
    wall: u64,
    idle: usize,
    discarded: usize,
) {
    let n = samples.len();
    assert!(elapsed > 0 && n > 0);
    let sum: u64 = samples.iter().sum();
    samples.sort_unstable();
    let p = |k: usize| samples[(n * k).div_ceil(100) - 1];
    let (p50, p95, p99, max) = (p(50), p(95), p(99), p(100));
    println!(
        "{name},{},{round},{width},{n},{elapsed},{sum},{p50},{p95},{p99},{max},{bytes},{wall},{idle},{discarded}",
        link()
    );
}
fn measure(
    name: &str,
    round: u64,
    count: u64,
    bytes: usize,
    warmup: u64,
    mut op: impl FnMut(u64) -> Result<()>,
) -> Result<()> {
    for i in 0..warmup {
        op(i)?
    }
    let mut samples = Vec::with_capacity(count as usize);
    let start = Instant::now();
    for i in 0..count {
        let t = Instant::now();
        op(i)?;
        samples.push(ns(t));
    }
    report(name, round, 1, ns(start), samples, bytes, 0, 0, 0);
    Ok(())
}
fn simple(c: &mut impl Queryable, v: i64) -> Result<()> {
    let value: Option<i64> = c.exec_first(SELECT, (v,))?;
    assert_eq!(value, Some(v));
    Ok(())
}
fn worker(p: &Pool, id: usize, n: usize) -> Result<(u32, Vec<u64>)> {
    let mut c = p.get_conn()?;
    let mut samples = Vec::with_capacity(n);
    for i in 0..n {
        let v = (1_000_000 * id + i) as i64;
        let t = Instant::now();
        simple(&mut c, v)?;
        samples.push(ns(t));
    }
    Ok((c.connection_id(), samples))
}
fn parallel(p: &Pool, width: usize, n: usize) -> Result<(HashSet<u32>, Vec<u64>)> {
    let mut ids = HashSet::new();
    let mut samples = Vec::with_capacity(n * width);
    thread::scope(|s| -> Result<()> {
        let tasks: Vec<_> = (1..=width)
            .map(|id| s.spawn(move || worker(p, id, n)))
            .collect();
        for task in tasks {
            let (id, mut times) = task.join().expect("worker failed")?;
            ids.insert(id);
            samples.append(&mut times);
        }
        Ok(())
    })?;
    assert_eq!(samples.len(), width * n);
    Ok((ids, samples))
}
fn write_bench(c: &mut Conn, round: u64, size: u64, count: u64) -> Result<()> {
    let flush: Option<i64> = c.exec_first(
        "SELECT CAST(@@global.innodb_flush_log_at_trx_commit AS SIGNED)",
        (),
    )?;
    assert_eq!(flush, Some(1));
    c.exec_drop(
        "CREATE TABLE blood_perf_020(id BIGINT PRIMARY KEY,label VARCHAR(32)) ENGINE=InnoDB",
        (),
    )?;
    let result = (|| -> Result<()> {
        let mut next = 0i64;
        measure(
            if size == 1 {
                "insert_commit"
            } else {
                "transaction_50"
            },
            round,
            count,
            0,
            10,
            |_| {
                if size > 1 {
                    c.query_drop("START TRANSACTION")?;
                }
                for _ in 0..size {
                    next += 1;
                    c.exec_drop(
                        "INSERT INTO blood_perf_020(id, label) VALUES (?, 'verified')",
                        (next,),
                    )?;
                    assert_eq!(c.affected_rows(), 1);
                }
                if size > 1 {
                    c.query_drop("COMMIT")?;
                }
                Ok(())
            },
        )?;
        let n: Option<i64> = c.exec_first(
            "SELECT COUNT(*) FROM blood_perf_020 WHERE label='verified'",
            (),
        )?;
        let sum: Option<i64> =
            c.exec_first("SELECT CAST(SUM(id) AS SIGNED) FROM blood_perf_020", ())?;
        assert_eq!(n, Some(next));
        assert_eq!(sum, Some(next * (next + 1) / 2));
        Ok(())
    })();
    if result.is_err() {
        c.query_drop("ROLLBACK")?;
    }
    c.exec_drop("DROP TABLE blood_perf_020", ())?;
    result
}
fn load_records(c: &mut Conn) -> Result<()> {
    c.exec_drop("CREATE TEMPORARY TABLE load_records(id BIGINT PRIMARY KEY, label VARCHAR(32)) ENGINE=InnoDB",())?;
    c.exec_drop(
        "INSERT INTO load_records SELECT seq, CONCAT('record-', seq) FROM seq_1_to_10000",
        (),
    )?;
    assert_eq!(c.affected_rows(), 10000);
    Ok(())
}
fn page(c: &mut Conn, round: u64) -> Result<()> {
    measure("rows_1000", round, 100, 0, 10, |_| {
        let rows: Vec<(i64, String)> = c.exec(
            "SELECT id, label FROM load_records ORDER BY id LIMIT 1000",
            (),
        )?;
        assert_eq!(rows.len(), 1000);
        for (i, (id, label)) in rows.into_iter().enumerate() {
            assert_eq!(id, (i + 1) as i64);
            assert_eq!(label, format!("record-{id}"));
        }
        Ok(())
    })?;
    Ok(())
}
fn binary(c: &mut Conn, round: u64, name: &str, size: usize, n: u64) -> Result<()> {
    let mut value = vec![0u8; size];
    value[..4].copy_from_slice(&0x7f1800fa_u32.to_le_bytes());
    value[size - 4..].copy_from_slice(&0x3f1234fe_u32.to_le_bytes());
    measure(name, round, n, size, n / 10, |_| {
        let echo: Option<Vec<u8>> = c.exec_first("SELECT CAST(? AS BINARY)", (&value,))?;
        assert!(echo.as_ref() == Some(&value));
        Ok(())
    })?;
    Ok(())
}
fn pooled(opts: &OptsBuilder, round: u64, width: usize) -> Result<()> {
    let p = pool(opts, width)?;
    parallel(&p, width, 100)?;
    let t = Instant::now();
    let (ids, samples) = parallel(&p, width, 10000)?;
    let elapsed = ns(t);
    assert_eq!(ids.len(), width);
    report(
        "parallel",
        round,
        width,
        elapsed,
        samples,
        0,
        0,
        ids.len(),
        0,
    );
    Ok(())
}
fn memory(opts: &OptsBuilder, name: &str) -> Result<()> {
    if name == "parallel8" {
        return pooled(opts, 1, 8);
    }
    let mut c = Conn::new(opts.clone())?;
    match name {
        "open_idle" => {
            measure("select_cached", 1, 1, 0, 0, |i| simple(&mut c, i as i64))?;
            thread::sleep(Duration::from_secs(2));
        }
        "select_cached" => measure("select_cached", 1, 5000, 0, 100, |i| {
            simple(&mut c, i as i64)
        })?,
        "rows_1000" => {
            load_records(&mut c)?;
            page(&mut c, 1)?;
        }
        "blob_1m" => binary(&mut c, 1, "blob_1m", 1048576, 100)?,
        _ => return Err("unknown case".into()),
    }
    Ok(())
}
fn speed(opts: &OptsBuilder, round: u64) -> Result<()> {
    measure("connect_close", round, 100, 0, 0, |_| {
        let c = Conn::new(opts.clone())?;
        assert!(c.connection_id() > 0);
        Ok(())
    })?;
    {
        let p = pool(opts, 1)?;
        let first = p.get_conn()?.connection_id();
        measure("checkout_select_reset", round, 500, 0, 0, |i| {
            let mut c = p.get_conn()?;
            assert_eq!(first, c.connection_id());
            simple(&mut c, i as i64)
        })?;
    }
    let mut c = Conn::new(opts.clone())?;
    load_records(&mut c)?;
    measure("ping", round, 2000, 0, 100, |_| {
        c.ping()?;
        Ok(())
    })?;
    {
        let mut uncached = Conn::new(opts.clone().stmt_cache_size(0usize))?;
        for cached in if round % 2 == 1 {
            [true, false]
        } else {
            [false, true]
        } {
            let session = if cached { &mut c } else { &mut uncached };
            measure(
                if cached {
                    "select_cached"
                } else {
                    "select_uncached"
                },
                round,
                5000,
                0,
                100,
                |i| simple(session, i as i64),
            )?;
        }
    }
    measure("primary_key", round, 5000, 0, 100, |i| {
        let key = ((i * 7919) % 10000 + 1) as i64;
        let row: Option<(i64, String)> =
            c.exec_first("SELECT id, label FROM load_records WHERE id=?", (key,))?;
        assert_eq!(row, Some((key, format!("record-{key}"))));
        Ok(())
    })?;
    page(&mut c, round)?;
    for (name, size, n) in [("blob_64k", 65536, 200), ("blob_1m", 1048576, 100)] {
        binary(&mut c, round, name, size, n)?;
    }
    if env::var("BLOOD_BENCH_WRITES").as_deref() == Ok("1") {
        write_bench(&mut c, round, 1, 200)?;
        write_bench(&mut c, round, 50, 100)?;
    }
    drop(c);
    for width in [1, 2, 4, 8] {
        pooled(opts, round, width)?;
    }
    Ok(())
}
fn soak(opts: &OptsBuilder, seconds: u64, batch: usize) -> Result<()> {
    let p = pool(opts, 4)?;
    let mut c = Conn::new(opts.clone())?;
    let original = c.connection_id();
    c.exec_drop(
        "CREATE TEMPORARY TABLE soak_anchor(id INT PRIMARY KEY,n BIGINT) ENGINE=InnoDB",
        (),
    )?;
    c.exec_drop("INSERT INTO soak_anchor VALUES(1,0)", ())?;
    let read = "SELECT n FROM soak_anchor WHERE id=1";
    let (mut seen, _) = parallel(&p, 4, 100)?;
    let mut expected = 0i64;
    let blobs = env::var("BLOOD_BENCH_VARIANT").as_deref() == Ok("blobs");
    let mut payload = vec![0u8; if blobs { 1048576 } else { 0 }];
    let begin = Instant::now();
    for i in 1..=seconds {
        c.query_drop("START TRANSACTION")?;
        c.exec_drop("UPDATE soak_anchor SET n=n+1 WHERE id=1", ())?;
        assert_eq!(c.affected_rows(), 1);
        assert_eq!(c.exec_first::<i64, _, _>(read, ())?, Some(expected + 1));
        if i % 2 == 1 {
            c.query_drop("COMMIT")?;
            expected += 1;
        } else {
            c.query_drop("ROLLBACK")?;
        }
        assert_eq!(c.exec_first::<i64, _, _>(read, ())?, Some(expected));
        if i % 10 == 0 {
            let result = c.exec_drop("INSERT INTO soak_anchor VALUES (1, -1)", ());
            assert!(matches!(result,Err(mysql::Error::MySqlError(ref e)) if e.code==1062));
            assert_eq!(c.exec_first::<i64, _, _>(read, ())?, Some(expected));
            if blobs {
                let n = payload.len();
                payload[..4].copy_from_slice(&(i as u32).to_le_bytes());
                payload[n / 2 - 1..n / 2 + 3].copy_from_slice(&((i * 3 + 41) as u32).to_le_bytes());
                payload[n - 4..].copy_from_slice(&((i + 0xff00ff) as u32).to_le_bytes());
                let echo: Option<Vec<u8>> =
                    c.exec_first("SELECT CAST(? AS BINARY)", (&payload,))?;
                assert!(echo.as_ref() == Some(&payload));
            }
        }
        let start = Instant::now();
        let (ids, samples) = parallel(&p, 4, batch)?;
        let elapsed = ns(start);
        seen.extend(ids.iter().copied());
        assert_eq!(
            c.exec_first::<u32, _, _>("SELECT CONNECTION_ID()", ())?,
            Some(original)
        );
        thread::sleep(Duration::from_secs(i).saturating_sub(begin.elapsed()));
        report(
            "soak",
            i,
            4,
            elapsed,
            samples,
            0,
            ns(begin),
            ids.len(),
            seen.len().saturating_sub(4),
        );
    }
    assert_eq!(expected, seconds.div_ceil(2) as i64);
    Ok(())
}
fn main() -> Result<()> {
    let opts = options()?;
    {
        let mut c = Conn::new(opts.clone())?;
        let version:Option<String>=c.exec_first("SELECT VARIABLE_VALUE FROM information_schema.SESSION_STATUS WHERE VARIABLE_NAME='SSL_VERSION'",())?;
        assert_eq!(
            version.as_deref(),
            Some(if link() == "tls" { "TLSv1.3" } else { "" })
        );
    }
    println!(
        "case,transport,round,workers,completed,elapsed_ns,sum_ns,p50_ns,p95_ns,p99_ns,max_ns,bytes_per_op,wall_ns,idle,discarded"
    );
    if env::var("BLOOD_BENCH_MODE").as_deref() == Ok("soak") {
        return soak(
            &opts,
            num("BLOOD_BENCH_SECONDS", 600, 86400)?,
            num("BLOOD_BENCH_BATCH", 250, 10000)? as usize,
        );
    }
    match env::var("BLOOD_BENCH_MODE").as_deref() {
        Ok("memory") => return memory(&opts, &env::var("BLOOD_BENCH_CASE")?),
        Ok("speed") | Err(env::VarError::NotPresent) => (),
        _ => return Err("unknown mode".into()),
    }
    for round in 1..=num("BLOOD_BENCH_ROUNDS", 3, 50)? {
        speed(&opts, round)?;
    }
    Ok(())
}
