import test from 'node:test'
import { strict as assert } from 'node:assert'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
const file=(...parts)=>readFileSync(join('results',...parts),'utf8').trim()
const data=JSON.parse(file('summary.json'))
function rows(...paths){
  const [header,...body]=file(...paths).split(/\r?\n/)
  const fields=header.split(',')
  return body.map(row=>Object.fromEntries(row.split(',').map((v,i)=>[fields[i],v])))
}
test('all supported account and transport probes succeeded',()=>{
  assert.equal(data.tests.length,3)
  assert.equal(data.tests.reduce((sum,t)=>sum+t.probes,0),14)
  assert.deepEqual(data.tests.map(t=>t.live),[54,54,55])
  for(const t of data.tests) assert.equal(t.count,t.live+22)
})
test('all eight positions, all echoes and correct even-sample medians',()=>{
  const order=rows('blobs','order.csv')
  assert.equal(order.length,128)
  const peaks=rows('blobs','peaks.csv')
  for(const [key,record] of Object.entries(data.blobs)){
    const group=order.filter(x=>x.client+'-'+x.link===key)
    assert.deepEqual(group.map(r=>+r.order).sort(),[0,1,2,3,4,5,6,7])
    const elapsed=group.map(x=>+rows('blobs',x.label+'.csv')[0].elapsed_ns).sort((a,b)=>a-b)
    const expected=5e10/elapsed[3]+5e10/elapsed[4]
    assert.ok(Math.abs(record.ops-expected)<1e-8)
    const rss=group.map(r=>+peaks.find(p=>p.label===r.label).peak_rss).sort((a,b)=>a-b)
    assert.equal(record.rss,(rss[3]+rss[4])/2097152)
  }
})
test('speed cohorts include all clients and worker widths',()=>{
  assert.equal(rows('speed','order.csv').length,30)
  assert.equal(Object.keys(data.speed).length,82)
  for(const item of Object.values(data.speed)) {
    assert.equal(item.runs,3)
    assert.ok(item.ops===item.rates.toSorted((a,b)=>a-b)[1])
    assert.ok(item.p95>=item.p50 && item.p99>=item.p95)
  }
})
test('ten paced clients, each with a four-connection pool',()=>{
  assert.equal(data.soak.reads,6000000)
  assert.equal(Object.keys(data.soak.clients).length,10)
  for(const [client,x] of Object.entries(data.soak.clients)){
    const raw=rows('soak',client+'.csv')
    assert.equal(raw.length,600)
    assert.equal(raw.reduce((s,v)=>s+Number(v.completed),0),600000)
    assert.ok(raw.every(v=>v.workers==='4' && v.discarded==='0' && v.idle==='4'))
    assert.equal(x.trend.length,60)
    assert.ok(x.rss<=x.peak && x.early<=x.peakCommit && x.late<=x.peakCommit)
  }
  assert.equal(data.soak.executions,6029830)
  assert.equal(data.soak.commits+data.soak.rollbacks,6000)
  assert.equal(data.soak.blobs,600)
})
test('idle capacities and recovery are bounded',()=>{
  for(const [label,p] of Object.entries(data.pool)) {
    const n=Number(label.split('-')[1])
    assert.ok(p.heldBuffers>=n && p.heldBuffers<=2*n)
    assert.ok(p.idleBuffers<=n/16)
  }
  assert.equal(Object.values(data.recovery).reduce((s,r)=>s+r.n,0),40)
})
test('results include no executable, data directory or secret material',()=>{
  for (const name of readdirSync('results',{recursive:true,withFileTypes:true})) {
    if(name.isDirectory()){assert.notEqual(name.name,'database');continue}
    assert.match(name.name,/\.(csv|txt|json)$/)
    const content=readFileSync(join(name.parentPath,name.name),'utf8')
    assert.doesNotMatch(content,/PRIVATE KEY|BEGIN CERTIFICATE|IDENTIFIED (?:BY|VIA)|MYSQL_PWD|MARIADB_PASSWORD|password=/i)
  }
})

test('all 6500 physical connection attempts remain in the data',()=>{
  let total=0
  for(const [client,record] of Object.entries(data.attempts)){
    const attempts=rows('attempts',client+'.csv')
    assert.equal(record.ok,attempts.filter(x=>x.status==='ok').length)
    assert.equal(record.failed,attempts.filter(x=>x.status!=='ok').length)
    assert.equal(record.count,record.ok+record.failed)
    total+=record.count
  }
  assert.equal(total,6500)
})

test('0.3.0 reproduction, 0.4.0 guarded checks and all generated framing cases',()=>{
  assert.match(file('before12','tests.txt'),/executed=3 passed=3 failed=0/)
  for(const g of ['guard12','underflow12'])assert.match(file(g,'tests.txt'),/executed=77 passed=77 failed=0/)
  const offline=file('offline.txt')
  assert.match(offline,/passed=22 failed=0/)
  assert.match(offline,/pass cases=1024/)
})
test('queued ownership, reset and drain under eight-way pressure',()=>{
  for(const link of ['tcp','tls']){
    const totals=data.pressure[link]
    const raw=rows('pressure','pressure-'+link+'.csv')
    assert.equal(totals.completed,12000)
    assert.equal(totals.created+totals.reused,12000)
    assert.equal(totals.drained,totals.created)
    assert.equal(totals.errors,0)
    assert.equal(totals.queued,raw.reduce((n,x)=>n+Number(x.queued),0))
    assert.ok(totals.peakWaiting<=6)
    assert.ok(totals.max>=totals.p99)
  }
})
test('fresh connections see no uncommitted increment after three database restarts',()=>{
  const control=rows('restart','restart-server.csv')
  assert.equal(control.length,3)
  for(const link of ['tcp','tls']){
    const raw=rows('restart','restart-'+link+'.csv')
    assert.equal(raw.length,3)
    for(const [i,x] of raw.entries()){
      assert.equal(x.rolled_back_value,control[i]['before_'+link])
      assert.equal(x.rolled_back_value,control[i]['after_'+link])
      assert.equal(+x.confirmed_value,i+1)
    }
    assert.equal(data.restart[link].committed,3)
    assert.equal(data.restart[link].discarded,6)
  }
})

test('Windows private working set and handle counts come from the process samples',()=>{
  const all=rows('soak','usage.csv').filter(x=>x.phase==='live')
  const middle=a=>{ const x=a.toSorted((v,w)=>v-w); return (x[Math.floor((x.length-1)/2)]+x[Math.floor(x.length/2)])/2 }
  for(const [client,item] of Object.entries(data.soak.clients)){
    const usage=all.filter(x=>x.process===client)
    assert.equal(item.samples,usage.length)
    assert.equal(item.privateRss,middle(usage.map(x=>Number(x.private_working_bytes)))/1048576)
    assert.equal(item.privateCommit,middle(usage.map(x=>Number(x.private_bytes)))/1048576)
    assert.equal(item.rss,middle(usage.map(x=>Number(x.working_bytes)))/1048576)
    assert.ok(item.privateRss>0 && item.privateRss<=item.rss)
    assert.ok(item.privateRssPeakSample<=item.peak && item.privateCommit<=item.peakCommit)
    assert.ok(item.earlyHandles>0 && item.lateHandles>0 && item.cpu>0)
  }
})

test('the driver documentation runs as a consumer on a separate server',()=>{
  assert.match(file('guides','tests.txt'),/executed=9 passed=9 failed=0 skipped=0 refused=0/)
  const all=rows('guides','server.csv')
  const change=name=>{
    const values=all.filter(x=>x.name===name)
    assert.equal(values.length,2)
    return Number(values.find(x=>x.stage==='done').value)-Number(values.find(x=>x.stage==='baseline').value)
  }
  assert.equal(change('Com_stmt_execute'),13)
  assert.equal(change('Com_insert'),3)
  assert.equal(change('Com_commit'),1)
  assert.equal(change('Ssl_finished_accepts'),1)
  assert.equal(change('Com_stmt_send_long_data'),2)
  assert.equal(change('Prepared_stmt_count'),0)
  assert.equal(change('Aborted_clients'),0)
  assert.equal(change('Aborted_connects'),0)
})
