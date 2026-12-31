use mysql::{Conn, OptsBuilder, SslOpts, prelude::*};
use std::{
    env,
    path::PathBuf,
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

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

fn main() -> Result<()> {
    use mysql::{DriverError, Error};
    use std::io::ErrorKind;
    let opts = options()?;
    let secure = link() == "tls";
    {
        let mut c = Conn::new(opts.clone())?;
        let v:Option<String>=c.exec_first("SELECT VARIABLE_VALUE FROM information_schema.SESSION_STATUS WHERE VARIABLE_NAME='SSL_VERSION'",())?;
        assert_eq!(v.as_deref(), Some(if secure { "TLSv1.3" } else { "" }));
    }
    println!("sample,status,connection_id,elapsed_ns");
    let count = if secure { 300 } else { 1000 };
    for k in 1..=count {
        let start = Instant::now();
        let (state, id) = match Conn::new(opts.clone()) {
            Ok(c) => {
                let id = c.connection_id();
                assert!(id > 0);
                drop(c);
                ("ok", id)
            }
            Err(Error::DriverError(DriverError::ConnectTimeout | DriverError::Timeout)) => {
                ("timeout", 0)
            }
            Err(Error::DriverError(DriverError::CouldNotConnect(Some((
                _,
                _,
                ErrorKind::TimedOut,
            ))))) => ("timeout", 0),
            Err(Error::IoError(e)) if e.kind() == ErrorKind::TimedOut => ("timeout", 0),
            Err(Error::IoError(_) | Error::DriverError(DriverError::CouldNotConnect(_))) => {
                ("connection", 0)
            }
            Err(e) => return Err(e.into()),
        };
        let ns = start.elapsed().as_nanos();
        println!("{k},{state},{id},{ns}");
    }
    Ok(())
}
