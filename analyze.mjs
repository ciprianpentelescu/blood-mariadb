// Aggregate complete campaigns, keeping interruptions separate. Read the
// unquoted CSV produced by the dedicated benchmark programs only.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { strict as check } from 'node:assert'
const base = process.argv[2] ?? 'results'
const part = process.argv[3]
const mib = x => x / 1048576
const sum = a => a.reduce((x,y) => x+y,0)
const median = a => {
  check.ok(a.length > 0 && a.every(Number.isFinite),'No valid samples')
  const s = a.toSorted((x,y) => x-y), mid = Math.floor(s.length/2)
  return s.length%2 ? s[mid] : (s[mid-1]+s[mid])/2
}
const atRank = (a,p) => a.toSorted((x,y) => x-y)[Math.ceil(p*a.length)-1]
const text = (dir,name) => readFileSync(join(base,dir,name),'utf8').replace(/^\uFEFF/,'').trim()
function csv(dir,name) {
  const [header,...lines] = text(dir,name+'.csv').split(/\r?\n/)
  const cols=header.split(',')
  check.equal(cols.length,new Set(cols).size)
  return lines.map(line => {
    const cells=line.split(',')
    check.equal(cells.length,cols.length,dir+'/'+name+' column mismatch')
    return Object.fromEntries(cols.map((k,i)=>[k,/^-?\d+$/.test(cells[i])?Number(cells[i]):cells[i]]))
  })
}
function counters(dir){
  check.equal(text(dir,'complete.txt'),'validated')
  const out={}
  for (const {stage,name,value} of csv(dir,'server')) {
    check.ok(Number.isSafeInteger(value) && value>=0)
    out[stage] ??= {}
    check.equal(out[stage][name],undefined,dir+' duplicate counter')
    out[stage][name]=value
  }
  check.equal(out.done.Prepared_stmt_count,0,dir+' handles at exit')
  check.equal(out.done.Threads_connected,1,dir+' should only have the observer')
  return out
}
function loaded(dir) {
  const p=csv(dir,'peaks')
  const by=Object.fromEntries(p.map(x=>[x.label,x]))
  check.equal(Object.keys(by).length,p.length)
  for(const peak of p) check.ok(peak.peak_rss>0 && peak.peak_commit>0 && peak.page_faults>0)
  return by
}
const names=['blood030','blood040','node','rust','inline','changed','bound','moved']
const types=['tcp','tls']
function validateSample(row,link) {
  check.equal(row.transport,link)
  check.ok(row.completed>0 && row.elapsed_ns>0 && row.sum_ns>0)
  check.ok(row.max_ns>=row.p99_ns && row.p99_ns>=row.p95_ns && row.p95_ns>=row.p50_ns && row.p50_ns>0)
}
function tests(){
  const output=[]
  const docs=counters('guides').done
  check.ok(text('guides','tests.txt').includes('executed=9 passed=9 failed=0 skipped=0 refused=0'))
  check.ok(text('guides','plugins.txt').includes('MariaDB 12.1.2'))
  check.equal(docs.Com_stmt_execute,13)
  check.equal(docs.Com_stmt_send_long_data,2)
  check.equal(docs.Com_commit,1)
  check.equal(docs.Ssl_finished_accepts,1)
  check.equal(docs.Aborted_clients+docs.Aborted_connects,0)
  const legacy=counters('before12').done
  check.ok(text('before12','tests.txt').includes('executed=3 passed=3 failed=0 skipped=0 refused=0'))
  check.equal(legacy.Com_stmt_execute,8)
  check.equal(legacy.Com_update,1)
  check.equal(legacy.Com_rollback,2)
  for(const g of ['guard12','underflow12']) {
    const log=text(g,'tests.txt')
    check.ok(log.includes(g==='guard12'?'guard=on':'guard=underflow'))
    check.ok(log.includes('executed=77 passed=77 failed=0 skipped=0 refused=0'))
    const db=counters(g).done
    check.equal(db.Com_stmt_send_long_data,50)
    check.equal(db.Com_kill,6)
    check.equal(db.Com_stmt_execute,337)
  }
  for(const major of [10,11,12]) {
    const dir='test'+major,probe='probes'+major
    const db=counters(dir).done, external=counters(probe).done
    const version=/MariaDB ([\d.]+)/.exec(text(dir,'plugins.txt'))[1]
    check.equal(version,({10:'10.11.14',11:'11.4.5',12:'12.1.2'})[major])
    const auth=['native','ed25519',...(major===12 ? ['parsec']:[])]
    const n=major===12 ? 77:76
    check.ok(text(dir,'tests.txt').includes('executed='+n+' passed='+n+' failed=0 skipped=0 refused=0'))
    check.equal(db.Com_stmt_execute,major===12?337:336)
    check.equal(db.Com_stmt_send_long_data,50)
    check.equal(db.Com_kill,6)
    check.equal(external.Com_stmt_execute,auth.length*2)
    check.equal(external.Ssl_finished_accepts,auth.length)
    for (const method of auth) for (const link of types) {
      const probeText=text(probe,method+'-'+link+'.txt')
      check.ok(probeText.includes(version) && probeText.endsWith('parameter 42'))
    }
    output.push({version,auth,count:n,live:n-22,probes:auth.length*2,exec:db.Com_stmt_execute,longData:db.Com_stmt_send_long_data})
  }
  return output
}
function measure(records) {
  const rates=records.map(x=>x.row.completed*1e9/x.row.elapsed_ns)
  const med = f => median(records.map(f))
  return {runs:rates.length,ops:median(rates),low:Math.min(...rates),high:Math.max(...rates),
    p50:med(x=>x.row.p50_ns/1e6),p95:med(x=>x.row.p95_ns/1e6),p99:med(x=>x.row.p99_ns/1e6),
    rss:med(x=>mib(x.mem.peak_rss)),commit:med(x=>mib(x.mem.peak_commit)),
    cpu:med(x=>x.mem.cpu_ms),faults:med(x=>x.mem.page_faults),rates}
}
function blobs(){
  const stages=counters('blobs'),order=csv('blobs','order'),peaks=loaded('blobs')
  const rounds=order.length/(names.length*2)
  check.ok(Number.isInteger(rounds) && rounds>=1)
  check.equal(Object.keys(peaks).length,order.length)
  const groups={}, positions={}
  let last=stages.baseline
  for(const {client,link,label,round,order:i,case:scenario} of order) {
    check.ok(names.includes(client) && types.includes(link))
    check.equal(label,[client,link,round].join('-'))
    const rows=csv('blobs',label)
    check.equal(rows.length,1)
    const row=rows[0],stage=stages[label]
    validateSample(row,link)
    const expected=({changed:'blob_changed',moved:'blob_moved',bound:'blob_bound'})[client]??'blob_1m'
    check.equal(scenario,expected)
    check.equal(row.case,expected)
    check.equal(row.completed,100)
    check.equal(row.bytes_per_op,1048576)
    check.equal(row.workers,1)
    check.equal(stage.Com_stmt_execute-last.Com_stmt_execute,111,label+' executions')
    check.equal(stage.Ssl_finished_accepts-last.Ssl_finished_accepts,link==='tls'?2:0,label+' TLS sessions')
    const sent=stage.Com_stmt_send_long_data-last.Com_stmt_send_long_data
    if(client==='node') check.ok(sent>0 && sent<=110)
    else check.equal(sent,['inline','rust'].includes(client)?0:110,label+' long data')
    const key=client+'-'+link
    ;(groups[key]??=[]).push({row,round,mem:peaks[label],sent})
    ;(positions[key]??=new Set()).add(i)
    last=stage
  }
  const output={}
  for(const link of types) for(const client of names) {
    const key=client+'-'+link, records=groups[key]
    check.equal(records.length,rounds)
    check.equal(positions[key].size,Math.min(rounds,names.length))
    check.deepEqual(records.map(x=>x.round),Array.from({length:rounds},(_,i)=>i+1))
    output[key]={...measure(records),longData:median(records.map(x=>x.sent))}
  }
  return output
}
function speed() {
  const order=csv('speed','order'),peaks=loaded('speed'),stage=counters('speed')
  const keys=['blood040','node','rust','ed25519','parsec']
  const groups={}
  const rounds=order.length/(keys.length*2)
  check.ok(Number.isInteger(rounds) && rounds>=1)
  const counts={connect_close:100,checkout_select_reset:500,ping:2000,select_cached:5000,select_uncached:5000,
    primary_key:5000,rows_1000:100,blob_64k:200,blob_1m:100,parallel:10000}
  let prev=stage.baseline
  for(const {client,link,label,mode,round} of order) {
    check.equal(label,[client,link,round].join('-'))
    check.ok(keys.includes(client) && types.includes(link))
    const rows=csv('speed',label), status=stage[label]
    check.equal(rows.length,mode==='speed'?13:1)
    const tls=status.Ssl_finished_accepts-prev.Ssl_finished_accepts
    if(link==='tls') check.ok(tls>=101)
    else check.equal(tls,0)
    for(const row of rows) {
      validateSample(row,link)
      check.equal(row.completed,counts[row.case]*row.workers,label+' '+row.case)
      const id=row.case==='parallel'?'parallel'+row.workers:row.case
      const key=[client,link,id].join('-')
      ;(groups[key]??=[]).push({row,mem:peaks[label],round})
    }
    prev=status
  }
  check.equal(Object.keys(groups).length,82)
  for(const records of Object.values(groups)) {
    check.equal(records.length,rounds)
    check.equal(new Set(records.map(x=>x.round)).size,rounds)
  }
  return Object.fromEntries(Object.entries(groups).map(([k,rs])=>[k,measure(rs)]))
}
function pool(){
  const stages=counters('pool')
  const peaks=loaded('pool'),samples=csv('pool','usage'),marks=csv('pool','phases')
  const output={}
  for(const n of [1,8,16]) for(const link of types) {
    const name='pool-'+link+'-'+n
    const raw=Object.fromEntries(text('pool',name+'.csv').split(/\r?\n/).map(x=>x.split(',')))
    check.equal(+raw.held,n)
    check.equal(+raw.idle,n)
    check.ok(+raw.idle_buffers<=n*65536)
    const details={peak:mib(peaks[name].peak_rss),heldBuffers:mib(+raw.held_buffers),idleBuffers:mib(+raw.idle_buffers)}
    for(const phase of ['held','idle']) {
      const t=marks.find(x=>x.process===name && x.phase===phase).timestamp
      const take=samples.filter(x=>x.process===name && x.phase==='live' && x.timestamp-t>=500 && x.timestamp-t<2000)
      check.ok(take.length>=8)
      details[phase]=mib(median(take.map(x=>x.working_bytes)))
      details[phase+'Commit']=mib(median(take.map(x=>x.private_bytes)))
      check.equal(stages[name+'-'+phase].Threads_connected,n+1)
    }
    check.equal(stages[name+'-closed'].Threads_connected,1)
    output[link+'-'+n]=details
  }
  return output
}
function recovery(){
  const db=counters('recovery')
  const out={}
  for(const link of types){
    const rows=csv('recovery','recovery-'+link)
    for(const type of ['stale_recovery','timeout_recovery']){
      const pick=rows.filter(x=>x.case===type)
      check.equal(pick.length,rows.length/2)
      check.ok(pick.length>0)
      pick.forEach((x,i)=>{
        validateSample(x,link)
        check.equal(x.round,i+1)
        check.equal(x.idle,1)
        check.equal(x.discarded,i+1)
      })
      const ms=pick.map(x=>x.elapsed_ns/1e6)
      out[link+'-'+type]={n:pick.length,median:median(ms),p95:atRank(ms,.95),max:Math.max(...ms)}
    }
  }
  check.equal(db.done.Prepared_stmt_count,0)
  return out
}
function soak(){
  const stages=counters('soak'),peaks=loaded('soak'),samples=csv('soak','usage')
  const db=stages.done,clients={},groups=['native','ed25519','parsec','node','rust']
  const seconds=600
  check.equal(Object.keys(peaks).length,10)
  const status=Object.values(stages)
  for(const s of status) {
    check.equal(s.Aborted_clients,0)
    check.equal(s.Aborted_connects,0)
  }
  for(const c of groups) for (const link of types) {
    const name=c+'-'+link, mem=peaks[name], rows=csv('soak',name)
    check.equal(rows.length,seconds)
    const usage=samples.filter(x=>x.process===name && x.phase==='live')
    check.ok(usage.length>=seconds-5)
    let previous=0
    rows.forEach((r,i)=>{
      validateSample(r,link)
      check.equal(r.case,'soak')
      check.equal(r.round,i+1)
      check.equal(r.discarded,0,name+' discarded connection')
      check.equal(r.completed,1000)
      check.equal(r.workers,4)
      check.ok(r.idle>=1 && r.idle<=4)
      check.ok(r.wall_ns>previous)
      previous=r.wall_ns
    })
    check.ok(usage.every(row=>row.private_working_bytes>0 && row.working_bytes>=row.private_working_bytes),name+' Windows private working set')
    const start=usage[0].timestamp
    const window=(lo,hi)=>usage.filter(x=>x.timestamp-start>=lo*1000 && x.timestamp-start<hi*1000)
    const second=window(60,120),last=window(540,600)
    const med=(group,k)=>mib(median(group.map(x=>x[k])))
    const early=med(second,'private_bytes'),late=med(last,'private_bytes')
    const trend=Array.from({length:60},(_,i)=>+med(window(10*i,10*i+10),'working_bytes').toFixed(3))
    const result={
      reads:sum(rows.map(r=>r.completed)),cycles:rows.length,seconds:rows.at(-1).wall_ns/1e9,
      medianP95:median(rows.map(r=>r.p95_ns/1e6)),slowest:Math.max(...rows.map(r=>r.max_ns/1e6)),
      batchP95:atRank(rows.map(x=>x.elapsed_ns/1e6),.95),cpu:mem.cpu_ms/1000,
      rss:med(usage,'working_bytes'),peak:mib(mem.peak_rss),peakCommit:mib(mem.peak_commit),
      secondRss:med(second,'working_bytes'),lastRss:med(last,'working_bytes'),
      privateRss:med(usage,'private_working_bytes'),privateCommit:med(usage,'private_bytes'),
      privateRssPeakSample:mib(Math.max(...usage.map(x=>x.private_working_bytes))),
      threads:median(usage.map(x=>x.threads)),maxThreads:Math.max(...usage.map(x=>x.threads)),
      early,late,change:late-early,trend,samples:usage.length,
      earlyHandles:median(second.map(x=>x.handles)),lateHandles:median(last.map(x=>x.handles))
    }
    check.ok(result.seconds>=600 && result.seconds<605)
    clients[name]=result
  }
  const count=Object.keys(clients).length,reads=sum(Object.values(clients).map(x=>x.reads))
  check.equal(reads,6000000)
  check.equal(db.Com_commit,seconds*count/2)
  check.equal(db.Com_rollback,seconds*count/2)
  check.equal(db.Com_update,seconds*count)
  // Per process: 1 transport query, 2 setup statements, 400 warm-up
  // reads, 4 checks per cycle, and 3 extra executions every 10 seconds.
  const executions=reads+count*(403+seconds*4+seconds/10*3)
  check.equal(db.Com_stmt_execute,executions)
  check.equal(db.Ssl_finished_accepts,30)
  const server=samples.filter(x=>x.process==='server' && x.phase==='live')
  return {clients,reads,executions,blobs:seconds/10*count,commits:db.Com_commit,rollbacks:db.Com_rollback,
    serverRss:mib(median(server.map(x=>x.working_bytes))),serverPeak:mib(Math.max(...server.map(x=>x.peak_working_bytes))),
    sessions:db.Max_used_connections,longData:db.Com_stmt_send_long_data,
    serverPrivateRss:mib(median(server.map(x=>x.private_working_bytes))),
    serverCommit:mib(median(server.map(x=>x.private_bytes))),serverCpuSample:server.at(-1).cpu_ms/1000}
}
function attempts(){
  const stages=counters('attempts'), order=csv('attempts','order')
  check.equal(order.length,10)
  const output={}, ids=new Set()
  let prev=stages.baseline
  for(const entry of order){
    const {client,link,label,attempts:count}=entry
    check.equal(label,client+'-'+link)
    const group=csv('attempts',label),status=stages[label]
    check.equal(group.length,count)
    check.equal(count,link==='tcp'?1000:300)
    const errors=[]
    group.forEach((v,i)=>{
      check.equal(v.sample,i+1)
      check.ok(v.elapsed_ns>0)
      if(v.status==='ok'){
        check.ok(v.connection_id>0 && !ids.has(v.connection_id))
        ids.add(v.connection_id)
      } else {
        check.ok(v.status==='timeout'||v.status==='connection')
        check.equal(v.connection_id,0)
        errors.push(v)
      }
    })
    // Each log slice includes one transport control session and one status poll.
    const ms=group.map(x=>x.elapsed_ns/1e6)
    const seen=status.Connections-prev.Connections-2
    const tls=status.Ssl_finished_accepts-prev.Ssl_finished_accepts
    const ok=count-errors.length
    check.ok(seen>=ok && seen<=count,label+' server count '+seen)
    if(link==='tls') check.ok(tls>=ok+1)
    else check.equal(tls,0)
    output[label]={count,ok,seen,failed:errors.length,timeouts:errors.filter(x=>x.status==='timeout').length,
      abortedConnects:status.Aborted_connects-prev.Aborted_connects,
      abortedClients:status.Aborted_clients-prev.Aborted_clients,
      p50:median(ms),p95:atRank(ms,.95),p99:atRank(ms,.99),max:Math.max(...ms)}
    prev=status
  }
  check.equal(sum(Object.values(output).map(v=>v.count)),6500)
  return output
}
function pressure(){
  const stages=counters('pressure'),peaks=loaded('pressure'),output={}
  let last=stages.baseline
  for(const link of types) {
    const label='pressure-'+link
    const rows=csv('pressure',label)
    check.equal(rows.length,3)
    for(const [i,row] of rows.entries()){
      check.equal(row.round,i+1)
      check.equal(row.transport,link)
      check.equal(row.workers,8)
      check.equal(row.completed,4000)
      check.equal(row.peak_open,2)
      check.ok(row.peak_waiting>=1 && row.peak_waiting<=6)
      check.ok(row.queued>0 && row.queued<=row.completed)
      check.equal(row.created,2)
      check.equal(row.reused,3998)
      check.equal(row.idle,2)
      check.equal(row.drained,2)
      for(const field of ['discarded','timeouts','failed','busy'])check.equal(row[field],0)
      check.ok(row.max_ns>=row.p99_ns && row.p99_ns>=row.p95_ns && row.p95_ns>=row.p50_ns && row.p50_ns>0)
    }
    const completed=sum(rows.map(x=>x.completed))
    check.equal(stages[label].Com_stmt_execute-last.Com_stmt_execute,completed*3+1)
    check.equal(stages[label].Ssl_finished_accepts-last.Ssl_finished_accepts,link==='tls'?7:0)
    check.equal(stages[label].Threads_connected,1)
    check.equal(stages[label].Prepared_stmt_count,0)
    last=stages[label]
    output[link]={rounds:rows.length,workers:8,capacity:2,completed,
      queued:sum(rows.map(r=>r.queued)),created:sum(rows.map(r=>r.created)),reused:sum(rows.map(r=>r.reused)),
      peakWaiting:Math.max(...rows.map(r=>r.peak_waiting)),drained:sum(rows.map(r=>r.drained)),
      errors:sum(rows.map(r=>r.discarded+r.timeouts+r.failed+r.busy)),ops:median(rows.map(r=>r.completed*1e9/r.elapsed_ns)),
      p50:median(rows.map(r=>r.p50_ns/1e6)),p95:median(rows.map(r=>r.p95_ns/1e6)),p99:median(rows.map(r=>r.p99_ns/1e6)),
      max:Math.max(...rows.map(r=>r.max_ns/1e6)),peak:mib(peaks[label].peak_rss)}
  }
  check.equal(stages.done.Aborted_connects+stages.done.Aborted_clients,0)
  return output
}

function restart(){
  const db=counters('restart'),peaks=loaded('restart'),output={}
  const control=csv('restart','restart-server')
  const final=csv('restart','restart-final')
  check.equal(control.length,3)
  check.equal(final.length,1)
  for(const [i,x] of control.entries()){
    check.equal(x.round,i+1)
    for(const link of types){
      check.equal(x['before_'+link],i)
      check.equal(x['after_'+link],i)
    }
    check.ok(x.shutdown_ms>0 && x.startup_ms>0)
    check.equal(db['before-'+x.round].Threads_connected,5)
    check.equal(db['after-'+x.round].Threads_connected,1)
    check.equal(db['after-'+x.round].Com_stmt_execute,0)
    check.equal(db['after-'+x.round].Prepared_stmt_count,0)
  }
  for(const link of types){
    const label='restart-'+link,rows=csv('restart',label)
    check.equal(rows.length,control.length)
    for(const [i,x] of rows.entries()){
      check.equal(x.round,i+1)
      check.equal(x.transport,link)
      check.equal(x.rolled_back_value,i)
      check.equal(x.confirmed_value,i+1)
      check.equal(x.open,1)
      check.equal(x.idle,1)
      check.equal(x.discarded,(i+1)*2)
      check.equal(x.down_failures+x.timeouts,i+1)
      check.equal(x.created,(i+1)*2+1)
      check.equal(x.reused,(i+1)*2)
      check.ok(x.down_ns>0 && x.ready_to_result_ns>0)
    }
    const end=rows.at(-1)
    check.equal(final[0][link],control.length)
    output[link]={rounds:rows.length,rolledBack:rows.length,committed:final[0][link],discarded:end.discarded,
      downFailures:end.down_failures,downTimeouts:end.timeouts,downMs:median(rows.map(x=>x.down_ns/1e6)),
      readyMs:median(rows.map(x=>x.ready_to_result_ns/1e6)),worstMs:Math.max(...rows.map(x=>x.ready_to_result_ns/1e6)),
      shutdownMs:median(control.map(x=>x.shutdown_ms)),startupMs:median(control.map(x=>x.startup_ms)),peak:mib(peaks[label].peak_rss)}
  }
  check.equal(db.done.Com_commit,2)
  check.equal(db.done.Com_update,2)
  return output
}
const analyses={tests,blobs,speed,soak,pool,recovery,attempts,pressure,restart}
if(part){
  check.ok(Object.hasOwn(analyses,part))
  console.log(JSON.stringify(analyses[part](),null,2))
} else {
  const values=Object.fromEntries(Object.entries(analyses).map(([k,read])=>[k,read()]))
  writeFileSync(join(base,'summary.json'),JSON.stringify(values,null,2)+'\n')
  for(const [name,section] of Object.entries(values)){
    const arr=Object.entries(name==='soak'?section.clients:section)
    const columns=Object.keys(arr[0][1]).filter(x=>!Array.isArray(arr[0][1][x]))
    const table=[['id',...columns],...arr.map(([k,r])=>[k,...columns.map(c=>r[c])])]
    writeFileSync(join(base,'summary-'+name+'.csv'),table.map(row=>row.join(',')).join('\n')+'\n')
  }
  console.log('Verified all suites and server counters')
}
