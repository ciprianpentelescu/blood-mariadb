import mariadb from 'mariadb'
import { hrtime } from 'node:process'

const env = process.env
const now = () => Number(hrtime.bigint())
const secure = env.BLOOD_BENCH_TLS === '1'
const schema = 'blood_test'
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

async function measure() {
  check(env.MARIADB_DATABASE === schema && config.user && config.password)
  if (secure) check(!!config.ssl.ca)
  const first = await connect()
  try {
    const v = await first.execute("SELECT VARIABLE_VALUE FROM information_schema.SESSION_STATUS WHERE VARIABLE_NAME='SSL_VERSION'")
    check(v.length === 1 && v[0][0] === (secure ? 'TLSv1.3' : ''))
  } finally { await first.end() }
  console.log('sample,status,connection_id,elapsed_ns')
  const count = secure ? 300 : 1000
  for (let i=1;i<=count;i++) {
    const start = now()
    let id = 0, state = 'ok'
    try {
      const conn = await connect()
      try {
        id = conn.threadId
        check(id > 0)
      } finally { await conn.end() }
    } catch (e) {
      if (['ETIMEDOUT','ER_CONNECTION_TIMEOUT','ER_SOCKET_TIMEOUT'].includes(e.code)) state='timeout'
      else if (['ECONNREFUSED','ECONNRESET','EPIPE','ER_SOCKET_UNEXPECTED_CLOSE'].includes(e.code)) state='connection'
      else throw e
    }
    const ns = now() - start
    console.log([i,state,id,ns].join(','))
  }
}
measure().catch(e=>{ console.error(e.code??e.name,e.errno??'');process.exitCode=1 })
