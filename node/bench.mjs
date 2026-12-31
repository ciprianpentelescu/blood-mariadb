import mariadb from 'mariadb'
import { hrtime } from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'

const env = process.env
const now = () => Number(hrtime.bigint())
const secure = env.BLOOD_BENCH_TLS === '1'
const link = secure ? 'tls' : 'tcp'
const schema = 'blood_test'
const select = 'SELECT CAST(? AS SIGNED)'
const writes = env.BLOOD_BENCH_WRITES === '1'
const check = ok => { if (!ok) throw new Error('invariant') }
const num = (key, fallback, max) => {
  const x = Number(env[key] ?? fallback)
  check(Number.isSafeInteger(x) && x >= 1 && x <= max)
  return x
}
const config = {
  host: secure ? 'localhost' : '127.0.0.1',
  port: num('MARIADB_PORT', 3306, 65535),
  user: env.MARIADB_USER, password: env.MARIADB_PASSWORD, database: schema,
  ssl: secure ? { ca: env.BLOOD_MARIA_TEST_CA, rejectUnauthorized: true, minVersion: 'TLSv1.3' } : false,
  rowsAsArray: true, charset: 'utf8mb4', bigIntAsNumber: true, checkNumberRange: true,
  connectTimeout: 5000, socketTimeout: 15000, permitLocalInfile: false, prepareCacheLength: 16
}
const connect = (extra = {}) => mariadb.createConnection({ ...config, ...extra })
const newPool = n => mariadb.createPool({ ...config, connectionLimit: n, minimumIdle: 0,
  resetAfterUse: true, minDelayValidation: 0 })
const scalar = async (c, sql, args = []) => {
  const rows = await c.execute(sql, args)
  check(rows.length === 1 && rows[0].length === 1)
  return rows[0][0]
}
const report = (name, round, workers, elapsed, samples, bytes = 0, wall = 0, idle = 0, discarded = 0) => {
  const n = samples.length
  check(n > 0 && elapsed > 0)
  const sum = samples.reduce((a,b) => a + b, 0)
  samples.sort((a,b) => a - b)
  const p = k => samples[Math.ceil(n * k / 100) - 1]
  console.log([name,link,round,workers,n,elapsed,sum,p(50),p(95),p(99),p(100),bytes,wall,idle,discarded].join(','))
}
async function measure(name, round, count, op, bytes = 0, warmup = Math.min(100, Math.floor(count / 10))) {
  for (let i = 0; i < warmup; i++) await op(i)
  const samples = new Array(count)
  const start = now()
  for (let i = 0; i < count; i++) {
    const t = now()
    await op(i)
    samples[i] = now() - t
  }
  report(name, round, 1, now() - start, samples, bytes)
}
async function worker(pool, id, n) {
  const c = await pool.getConnection()
  try {
    const samples = new Array(n)
    for (let i = 0; i < n; i++) {
      const expected = id * 1000000 + i
      const t = now()
      check(await scalar(c, select, [expected]) === expected)
      samples[i] = now() - t
    }
    return samples
  } finally { await c.release() }
}
async function parallel(pool, width, n) {
  const sets = await Promise.all(Array.from({length: width}, (_, i) => worker(pool, i+1, n)))
  const samples = []
  for (const set of sets) samples.push(...set)
  check(samples.length === width * n)
  return samples
}
async function pooled(round, width) {
  const pool = newPool(width)
  try {
    await parallel(pool, width, 100)
    const start = now()
    const samples = await parallel(pool, width, 10000)
    const elapsed = now() - start
    check(pool.idleConnections() === width)
    report('parallel', round, width, elapsed, samples, 0, 0, pool.idleConnections())
  } finally { await pool.end() }
}
async function checkout(round) {
  const pool = newPool(1)
  try {
    const first = await pool.getConnection()
    const id = first.threadId
    await first.release()
    const samples = []
    const start = now()
    for (let i = 0; i < 500; i++) {
      const t = now()
      const c = await pool.getConnection()
      try {
        check(c.threadId === id && await scalar(c, select, [i]) === i)
      } finally { await c.release() }
      samples.push(now() - t)
    }
    report('checkout_select_reset', round, 1, now() - start, samples, 0, 0, pool.idleConnections())
  } finally { await pool.end() }
}

async function insert(c, round, size, count) {
  check(await scalar(c, 'SELECT CAST(@@global.innodb_flush_log_at_trx_commit AS SIGNED)') === 1)
  await c.execute('CREATE TABLE blood_perf_020(id BIGINT PRIMARY KEY,label VARCHAR(32)) ENGINE=InnoDB', [])
  try {
    let next = 0
    await measure(size === 1 ? 'insert_commit' : 'transaction_50', round, count, async () => {
      if (size > 1) await c.beginTransaction()
      for (let j = 0; j < size; j++) {
        const res = await c.execute("INSERT INTO blood_perf_020(id, label) VALUES (?, 'verified')", [++next])
        check(res.affectedRows === 1)
      }
      if (size > 1) await c.commit()
    }, 0, 10)
    check(await scalar(c, "SELECT COUNT(*) FROM blood_perf_020 WHERE label='verified'") === next)
    check(await scalar(c, 'SELECT CAST(SUM(id) AS SIGNED) FROM blood_perf_020') === next * (next + 1) / 2)
  } finally {
    await c.rollback()
    await c.execute('DROP TABLE blood_perf_020', [])
  }
}
async function loadRecords(c) {
  await c.execute('CREATE TEMPORARY TABLE load_records(id BIGINT PRIMARY KEY, label VARCHAR(32)) ENGINE=InnoDB', [])
  const init = await c.execute("INSERT INTO load_records SELECT seq, CONCAT('record-', seq) FROM seq_1_to_10000", [])
  check(init.affectedRows === 10000)
}
async function page(c, round) {
  await measure('rows_1000', round, 100, async () => {
    const rows = await c.execute('SELECT id, label FROM load_records ORDER BY id LIMIT 1000', [])
    check(rows.length === 1000)
    for (let j=0; j<rows.length; j++) check(rows[j][0] === j+1 && rows[j][1] === 'record-' + (j+1))
  })
}
async function binary(c, round, name, bytes, n) {
  const payload = Buffer.alloc(bytes)
  payload.writeUInt32LE(0x7f1800fa)
  payload.writeUInt32LE(0x3f1234fe, bytes-4)
  await measure(name, round, n, async () => {
    const echo = await scalar(c, 'SELECT CAST(? AS BINARY)', [payload])
    check(Buffer.isBuffer(echo) && echo.equals(payload))
  }, bytes)
}
async function memory(name) {
  if (name === 'parallel8') return pooled(1,8)
  const c = await connect()
  try {
    if (name === 'select_cached' || name === 'open_idle') {
      await measure('select_cached', 1, name === 'open_idle' ? 1 : 5000, async i =>
        check(await scalar(c, select, [i]) === i))
      if (name === 'open_idle') await sleep(2000)
    } else if (name === 'rows_1000') {
      await loadRecords(c)
      await page(c, 1)
    } else if (name === 'blob_1m') await binary(c, 1, 'blob_1m', 1048576, 100)
    else throw new Error('unknown case')
  } finally { await c.end() }
}
async function speed(round) {
  await measure('connect_close', round, 100, async () => {
    const c = await connect()
    check(c.threadId > 0)
    await c.end()
  }, 0, 0)
  await checkout(round)
  const c = await connect()
  try {
    await loadRecords(c)
    await measure('ping', round, 2000, () => c.ping())
    const uncached = await connect({prepareCacheLength: 0})
    try {
      for (const cached of (round % 2 ? [true, false] : [false, true])) {
        const session = cached ? c : uncached
        await measure(cached ? 'select_cached' : 'select_uncached', round, 5000, async i =>
          check(await scalar(session, select, [i]) === i))
      }
      // This ping is outside both timed loops. Wait for a server response
      // after the final uncached statement close, before terminating TLS.
      await uncached.ping()
    } finally { await uncached.end() }
    await measure('primary_key', round, 5000, async i => {
      const key = i * 7919 % 10000 + 1
      const result = await c.execute('SELECT id, label FROM load_records WHERE id=?', [key])
      check(result.length === 1 && result[0][0] === key && result[0][1] === 'record-' + key)
    })
    await page(c, round)
    for (const [name, bytes, n] of [['blob_64k',65536,200],['blob_1m',1048576,100]]) {
      await binary(c, round, name, bytes, n)
    }
    if (writes) { await insert(c,round,1,200); await insert(c,round,50,100) }
  } finally { await c.end() }
  for(const width of [1,2,4,8]) await pooled(round,width)
}

async function soak(seconds, batch) {
  const pool = newPool(4)
  const seen = new Set()
  pool.on('connection', session => seen.add(session.threadId))
  const c = await connect()
  try {
    const original = c.threadId
    await c.execute('CREATE TEMPORARY TABLE soak_anchor(id INT PRIMARY KEY,n BIGINT) ENGINE=InnoDB', [])
    await c.execute('INSERT INTO soak_anchor VALUES(1,0)', [])
    const get = () => scalar(c,'SELECT n FROM soak_anchor WHERE id=1')
    await parallel(pool,4,100)
    let expected = 0
    const payload = env.BLOOD_BENCH_VARIANT === 'blobs' ? Buffer.alloc(1048576) : null
    const begin = now()
    for(let i=1;i<=seconds;i++) {
      await c.beginTransaction()
      const written = await c.execute('UPDATE soak_anchor SET n=n+1 WHERE id=1', [])
      check(written.affectedRows === 1 && await get() === expected + 1)
      if(i % 2) { await c.commit(); expected++ } else await c.rollback()
      check(await get() === expected)
      if(i % 10 === 0) {
        let duplicate = false
        try { await c.execute('INSERT INTO soak_anchor VALUES (1, -1)', []) }
        catch(e) { if(e.errno !== 1062) throw e; duplicate=true }
        check(duplicate && await get() === expected)
        if (payload) {
          payload.writeUInt32LE(i, 0)
          payload.writeUInt32LE(i*3+41, payload.length/2-1)
          payload.writeUInt32LE(i+0xff00ff, payload.length-4)
          const echo = await scalar(c, 'SELECT CAST(? AS BINARY)', [payload])
          check(Buffer.isBuffer(echo) && echo.equals(payload))
        }
      }
      const start = now()
      const samples = await parallel(pool,4,batch)
      const elapsed = now() - start
      check(await scalar(c,'SELECT CONNECTION_ID()') === original)
      check(pool.totalConnections() === pool.idleConnections() && pool.totalConnections() <= 4)
      const wait = begin+i*1e9-now()
      if(wait>0) await sleep(Math.ceil(wait/1e6))
      check(seen.size >= pool.idleConnections())
      report('soak',i,4,elapsed,samples,0,now()-begin,pool.idleConnections(),Math.max(0, seen.size-4))
    }
    check(expected === Math.ceil(seconds/2))
  } finally { await c.end(); await pool.end() }
}

async function main() {
  check(env.MARIADB_DATABASE === schema && config.user && config.password)
  if(secure) check(!!config.ssl.ca)
  const c = await connect()
  try {
    const v = await scalar(c,"SELECT VARIABLE_VALUE FROM information_schema.SESSION_STATUS WHERE VARIABLE_NAME='SSL_VERSION'")
    check(v === (secure ? 'TLSv1.3' : ''))
  } finally { await c.end() }
  console.log('case,transport,round,workers,completed,elapsed_ns,sum_ns,p50_ns,p95_ns,p99_ns,max_ns,bytes_per_op,wall_ns,idle,discarded')
  const rounds = num('BLOOD_BENCH_ROUNDS',3,50)
  if(env.BLOOD_BENCH_MODE === 'soak') await soak(num('BLOOD_BENCH_SECONDS',600,86400),num('BLOOD_BENCH_BATCH',250,10000))
  else if (env.BLOOD_BENCH_MODE === 'memory') await memory(env.BLOOD_BENCH_CASE)
  else if ((env.BLOOD_BENCH_MODE ?? 'speed') === 'speed') {
    for(let r=1;r<=rounds;r++) await speed(r)
  } else throw new Error('unknown mode')
}
main().catch(e => {
  console.error(e.code ?? e.name, e.errno ?? '', e.stack?.split('\n').filter(line => line.includes('bench.mjs:')).join('\n'))
  process.exitCode = 1
})
