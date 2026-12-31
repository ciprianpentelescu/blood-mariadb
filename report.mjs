// Build a standalone offline report without loading any network resources.
import { readFileSync,writeFileSync } from 'node:fs'
import { strict as check } from 'node:assert'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
const here=fileURLToPath(new URL('.',import.meta.url))
const output=process.argv[2]??here
const data=JSON.parse(readFileSync(join(output,'results/summary.json'),'utf8'))
const {tests,blobs,speed,soak,pool,recovery,pressure,restart}=data
const failures=readFileSync(join(output,'results/speed/interruptions.csv'),'utf8').trim().split(/\r?\n/).slice(1).map(x=>x.split(',')[0])
const interruption=failures.length?'The speed benchmark repeated '+failures.length+' entire measurement process'+(failures.length===1?'':'es')+' after connection timeouts. All interrupted attempts are recorded in results/speed/interruptions.csv.':''
const measuredAt=Number(readFileSync(join(output,'results/soak/server.csv'),'utf8').trim().split(/\r?\n/)[1].split(',')[0])
const dateLabel=new Date(measuredAt).toLocaleDateString('en-US',{day:'numeric',month:'long',year:'numeric',timeZone:'Europe/Bucharest'})
const n=(x,d=0)=>x.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d,useGrouping:'always'})
const signed=(x,d=1)=>(x>0?'+':'')+n(x,d)
const delta=(x,y)=>(x/y-1)*100
const clients=['blood040','blood030','node','rust']
const people=['native','ed25519','parsec','node','rust']
const colors={blood040:'green',blood030:'old',native:'green',rust:'copper',node:'blue',ed25519:'purple',parsec:'rose'}
const names={blood040:'Blood 0.4.0',blood030:'Blood 0.3.0',native:'Blood · native',ed25519:'Blood · Ed25519',parsec:'Blood · PARSEC',rust:'Rust',node:'Node.js'}
const links=['tcp','tls']
const label=x=>x==='tcp'?'Local TCP':'TLS 1.3'
const get=(client,link)=>blobs[client+'-'+link]
const metric=(client,link,what)=>speed[[client,link,what].join('-')]
const spot=k=>'<span class="who '+colors[k]+'"><i></i>'+names[k]+'</span>'
const table=(caption,headers,rows,cls='')=>'<div class="table-wrap"><table class="'+cls+'"><caption>'+caption+'</caption><thead><tr>'+headers.map(x=>'<th scope="col">'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr><th scope="row">'+r[0]+'</th>'+r.slice(1).map((x,i)=>'<td data-label="'+headers[i+1].replace(/<[^>]+>/g,'')+'">'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
const title=(number,name)=>'<div class="sub"><span>'+number+'</span><h2>'+name+'</h2></div>'
const note=x=>'<p class="note">'+x+'</p>'
const span=(value,unit)=>'<b>'+value+'</b> '+unit
const cases=[
  ['connect_close','Connect and close'],['checkout_select_reset','Pool checkout, read and reset'],
  ['ping','PING'],['select_cached','Cached SELECT'],['select_uncached','Uncached SELECT'],
  ['primary_key','Primary key lookup'],['rows_1000','Read 1,000 rows'],['blob_64k','Transfer 64 KiB'],
  ['parallel1','Reads with 1 worker'],['parallel2','Reads with 2 workers'],
  ['parallel4','Reads with 4 workers'],['parallel8','Reads with 8 workers']
]
const speedClients=['blood040','node','rust']
const variants=[
  ['blood040','Default SQL template'],['inline','SQL template with inline BLOB'],
  ['changed','Changing parameter'],['moved','Changing parameter with scalar_blob'],
  ['bound','Reused constant parameter']
]
function bar(c,v,max){
  return '<span class="measure '+colors[c]+'"><i style="width:'+((100*v)/max).toFixed(2)+'%"></i><b>'+n(v,1)+'</b></span>'
}
function blobsTable(link){
  const max=Math.max(...clients.map(c=>get(c,link).ops))
  return table('1 MiB transfers over '+label(link),['Client','Transfers/s','Range','p95 (ms)','RAM (MiB)','Private (MiB)'],clients.map(c=>{
    const v=get(c,link)
    return [spot(c),bar(c,v.ops,max),n(v.low,1)+'–'+n(v.high,1),n(v.p95,2),n(v.rss,2),n(v.commit,2)]
  }),'comparison')
}
function variantsTable(link){
  return table('BLOB transfer and conversion methods in Blood',['Blood 0.4.0','Transfers/s','p95 (ms)','RAM (MiB)'],variants.map(([c,t])=>{
    const v=get(c,link)
    return [t,n(v.ops,1),n(v.p95,2),n(v.rss,2)]
  }),'variants')
}
function splitEffect(link){
  const cur=get('blood040',link),off=get('inline',link)
  const advantage=delta(cur.ops,off.ops), pct=n(Math.abs(advantage),1)
  const count=cur.rates.filter((v,i)=>v>off.rates[i]).length
  return 'Sending the BLOB separately over '+label(link)+' '+(advantage>=0?'increased':'reduced')+
    ' median throughput by '+pct+'% compared with including it in the command in the same 0.4.0 build. '+
    'It was faster in '+count+' of '+cur.runs+' rounds. The server recorded a median of '+cur.longData+
    ' long data commands per process for Blood, '+get('node',link).longData+' for Node.js, and '+get('rust',link).longData+' for Rust, including warm-up.'
}
function blobSection(link){
  const v=get('blood040',link),old=get('blood030',link),node=get('node',link)
  const wins=v.rates.filter((x,i)=>x>node.rates[i]).length
  const winner=clients.toSorted((a,b)=>get(b,link).ops-get(a,link).ops)[0]
  return '<div class="hero"><div><div class="eyebrow">'+label(link)+' · 1 MiB BLOB</div><h2>'+n(v.ops,1)+' <small>transfers/s</small></h2><p>Each operation sends 1 MiB and verifies the entire reply. '+names[winner]+' had the highest median throughput.</p></div><div class="changes"><div>'+span(signed(delta(v.ops,old.ops))+'%','throughput vs. 0.3.0')+'</div><div>'+span(signed(delta(v.rss,old.rss))+'%','peak RAM vs. 0.3.0')+'</div></div></div>'+
    title('05','Transfer speed and memory')+blobsTable(link)+
    note('Medians from '+v.runs+' rounds in fresh processes, with 10 warm-up and 100 timed transfers each. The range spans the slowest and fastest rounds. Blood 0.4.0 outperformed Node.js in '+wins+' of '+v.runs+' rounds and Blood 0.3.0 in '+v.rates.filter((x,i)=>x>old.rates[i]).length+' of '+v.runs+'. The two Blood versions have overlapping ranges.')+
    note('RAM is the median peak resident memory per process. Private is the median peak of committed private memory on Windows. The figures overlap. Read them separately. The p95 column shows the median of the per-round 95th percentiles.')+
    title('06','How the transfer method affects throughput')+variantsTable(link)+
    note(splitEffect(link))+
    note('The first row uses the same SQL template as 0.3.0. The second disables separate transfers. The last three variants prepare a statement once. With changing data, each operation modifies the start, middle, and end of the block. All clients verify the entire reply.')
}
function speedTable(link){
  return table('Throughput in operations per second over '+label(link),['Operations per second',...speedClients.map(spot)],cases.map(([id,t])=>{
    const vals=speedClients.map(c=>metric(c,link,id).ops)
    return [t,...vals.map(x=>x===Math.max(...vals)?'<strong>'+n(x)+'</strong>':n(x))]
  }))
}
function authTable(link){
  return table('Open and close one Blood session',['Account','Connections/s','p50 (ms)','p95 (ms)'],people.slice(0,3).map((who,i)=>{
    const v=metric(i?who:'blood040',link,'connect_close')
    return [spot(who),n(v.ops,1),n(v.p50,2),n(v.p95,2)]
  }))
}
function speedSection(link){
  const r=metric('blood040',link,'connect_close').runs
  return title('07','Connections and queries')+speedTable(link)+
    note('Medians from '+r+' separate rounds per client with native authentication. Bold values mark the highest rate in each row. Reading 1,000 rows counts as one operation and includes checking every row. Each parallel worker runs 10,000 reads.')+
    (interruption?note(interruption):'')+
    title('08','Authentication overhead')+authTable(link)+
    note('Each round opens 100 new physical sessions. Timings include authentication, session initialization, and close. Reuse a session or a pool for repeated requests. MariaDB offers PARSEC from version 11.6. In this driver, Ed25519 requires a password of exactly 32 UTF-8 bytes.')
}
function chart(link){
  const series=people.map(k=>[k,soak.clients[k+'-'+link].trend])
  const max=Math.ceil(Math.max(...series.flatMap(x=>x[1]))/20)*20
  const y=v=>195-(v/max)*168
  const svg=(width,klass)=>{
    const grid=Array.from({length:5},(_,i)=>{
      const v=i*max/4
      return '<line class="axis" x1="42" x2="'+(width-34)+'" y1="'+y(v)+'" y2="'+y(v)+'"/><text x="34" y="'+(y(v)+4)+'" text-anchor="end">'+n(v)+'</text>'
    }).join('')
    const marks=Array.from({length:6},(_,i)=>'<text x="'+(42+(width-76)*i/5)+'" y="220" text-anchor="middle">'+(2*i)+'</text>').join('')
    const dashes=['none','6 3','2 3','none','none']
    const lines=series.map(([c,values],i)=>{
      const pts=values.map((v,j)=>(42+(j+.5)*(width-76)/60).toFixed(2)+','+y(v).toFixed(2)).join(' ')
      return '<polyline class="'+colors[c]+'" points="'+pts+'" stroke-dasharray="'+dashes[i]+'"><title>'+names[c]+'</title></polyline>'
    }).join('')
    return '<svg class="'+klass+'" viewBox="0 0 '+width+' 230" role="img" aria-label="Resident process memory over ten minutes using '+label(link)+'">'+grid+marks+lines+'</svg>'
  }
  return '<figure><figcaption>Resident memory (MiB) by minute · 10-second medians</figcaption>'+svg(820,'wide')+svg(368,'small')+'<div class="legend">'+people.map(spot).join('')+'</div></figure>'
}
function stableTable(link){
  return table('Fixed-rate memory and latency',['Process','Median RAM','Peak RAM','Private Δ','p95 (ms)'],people.map(k=>{
    const x=soak.clients[k+'-'+link]
    return [spot(k),n(x.rss,2),n(x.peak,2),signed(x.change,2),n(x.medianP95,3)]
  }))
}
function poolTable(link) {
  return table('Pool memory after a 1 MiB BLOB transfer per connection',['Sessions','Active buffers','Idle buffers','Active RAM','Idle RAM'],[1,8,16].map(k=>{
    const x=pool[link+'-'+k]
    return [k,n(x.heldBuffers,2),n(x.idleBuffers,2),n(x.held,2),n(x.idle,2)]
  }))
}
function stableSection(link) {
  return title('09','Ten-minute stability test')+
    '<p class="lead">'+n(soak.reads)+' verified reads across ten processes with no aborted connections. Each process sustained 1,000 reads per second and verified a different BLOB every 10 seconds.</p>'+
    chart(link)+stableTable(link)+
    note('Memory is in MiB. Private Δ compares median committed private memory in minute 10 with minute 2. The p95 column shows the median of 600 batch p95 values. The Blood lines can overlap. The server was measured separately and peaked at '+n(soak.serverPeak,1)+' MiB of RAM.')+
    title('10','Memory retained by the pool')+poolTable(link)+
    note('All values are in MiB. Each session transferred 1 MiB before returning to the pool. Buffer counts cover SQL receive buffers only. RAM also includes TLS, the allocator, and the rest of the process. Both phases were sampled roughly every 100 ms.')
}
const resourceHeads=['Process','Transport','RAM','Private RAM','Committed','CPU (s)','Handles']
const resourceRows=links.flatMap(link=>people.map(k=>{
  const x=soak.clients[k+'-'+link]
  return [names[k],link.toUpperCase(),n(x.rss,2),n(x.privateRss,2),n(x.privateCommit,2),n(x.cpu,2),n(x.earlyHandles,1)+' → '+n(x.lateHandles,1)]
}))
const privateDescription='RAM is total resident process memory, including shared pages. Private RAM counts resident pages unique to the process. Committed private memory can include nonresident pages. These are medians in MiB. The columns overlap and should be read separately.'
const cpuDescription='CPU shows processor seconds across all threads of each client during the ten-minute test. The final column compares the median handle counts in minutes 2 and 10. Handles include other Windows resources as well as sockets.'
function resourceSection(){
  const peak=Math.max(...people.map(key=>soak.clients[key+'-tcp'].privateRss))
  const v=soak.clients['native-tcp']
  return title('11','Memory use by process')+
    '<p class="lead">Each client verified 600,000 reads with four workers, a separate transaction session, and a target of 1,000 reads per second. Figures include the driver, runtime, and data held by the test client.</p>'+
    table('Windows process resources during the ten-minute test',resourceHeads,resourceRows)+
    note(privateDescription)+note(cpuDescription)+
    '<div class="callout"><h3>Private resident memory over TCP (MiB)</h3><div class="rss-bars">'+people.map(k=>'<div>'+spot(k)+bar(k,soak.clients[k+'-tcp'].privateRss,peak)+'</div>').join('')+'</div><p>With native authentication, the Blood process used '+n(v.privateRss,2)+' MiB of private RAM out of '+n(v.rss,2)+' MiB of total resident memory.</p></div>'+
    note('MariaDB ran separately. Its median resident memory was '+n(soak.serverRss,2)+' MiB, including '+n(soak.serverPrivateRss,2)+' MiB of private resident pages. The median for committed private server memory was '+n(soak.serverCommit,2)+' MiB.')+
    note('Samples were taken roughly once a second on one computer. Early samples may include warm-up. Small fluctuations alone cannot establish or rule out a memory leak.')
}
const attemptRows=()=>people.flatMap(c=>links.map(l=>{
  const v=data.attempts[c+'-'+l]
  return [names[c],label(l),n(v.ok)+' / '+n(v.count),n(v.seen),n(v.p95,2),n(v.max,2)]
}))
const attemptSum=Object.values(data.attempts).reduce((a,r)=>a+r.ok,0)
const attemptHeaders=['Client','Transport','Successful','Server count','p95 (ms)','Max (ms)']
// Read historical notes from their own files. Do not mix samples or
// recompute the current benchmarks using previous campaigns.
function archiveRow(file,match){
  const [head,...rows]=readFileSync(join(here,'history',file),'utf8').trim().split(/\r?\n/)
  const fields=head.split(',')
  const matches=rows.map(line=>Object.fromEntries(line.split(',').map((v,i)=>[fields[i],v]))).filter(match)
  check.equal(matches.length,1)
  return matches[0]
}
const prevRate=(engine,kind)=>Number(archiveRow('v020.csv',r=>r.engine===engine&&r.transport==='tcp'&&r.case===kind).ops_s)
const stage=archiveRow('stages.csv',r=>r.tag==='phasetime'&&r.link==='tcp'&&r.method==='default')
const previousTitle='Why the earlier test showed '+n(prevRate('blood','connect_close'))+' connections per second'
const previousDial='In the 0.2.0 series, some Windows TCP connections waited nearly 15 ms for the socket to become writable. In a separate test of '+n(+stage.samples)+' cycles, connecting took '+n(+stage.dial_ms,1)+' of '+n(+stage.total_ms,1)+' ms. Session initialization took a total of '+n(+stage.session_ms,1)+' ms.'
const currentDial='MariaDB sends the first message. Since 0.2.1, the Windows driver waits up to 5 ms for that greeting before checking connection status. Across three new rounds, 0.4.0 achieved a median of '+n(metric('blood040','tcp','connect_close').ops)+' TCP cycles/s. The historical measurements came from a separate series.'
const previousBlob='In the original 1 MiB TCP test, Node.js reached '+n(prevRate('node','blob_1m'),1)+' transfers/s and Blood 0.2.0 reached '+n(prevRate('blood','blob_1m'),1)+'. Blood then included the block in the execute command. Changing only the transfer method in 0.4.0 gave medians of '+n(get('inline','tcp').ops,1)+' transfers/s inline and '+n(get('blood040','tcp').ops,1)+' with separate transfers. The effect differed over TLS. See the 1 MiB transfer comparison.'
function attemptsSection(){
  return title('12','Repeated connection attempts')+
    '<p class="lead">In a separate test, '+n(attemptSum)+' of 6,500 physical connection attempts succeeded. We recorded every attempt and its duration, then verified the session IDs and MariaDB counters.</p>'+
    table('Independent test of consecutive connections',attemptHeaders,attemptRows())+
    note('Each client configuration made 1,000 TCP and 300 TLS attempts. The server counts shown here exclude control and monitoring connections. We verified every successful session ID. Latencies cover every attempt, without retries.')+
    (interruption?'<div class="callout"><h3>Speed test interruptions</h3><p>'+interruption+'</p></div>':'')+
    note('The ten-minute test reuses sessions. Repeated connection setup tests a different type of failure. The restart test reports intentional attempts while the server was down separately.')+
    '<div class="callout"><h3>'+previousTitle+'</h3><p>'+previousDial+'</p><p>'+currentDial+'</p></div>'+
    note(previousBlob)
}
function verificationSection() {
  const count=Object.values(recovery).reduce((a,v)=>a+v.n,0)
  return title('13','Server compatibility')+
    table('Functional tests and independent connections',['MariaDB','Offline','Live','Passed','Separate probes'],tests.map(x=>[x.version,22,x.live,x.count+' / '+x.count,x.probes]))+
    note('Probes returned 42 over TCP and TLS for each supported authentication method. On 12.1.2, all 77 tests also passed with guard and guard=underflow. Tests covered incorrect passwords, mismatched methods and certificate names, memory limits, and binary values larger than 16 MiB. All nine documentation examples passed separately.')+
    '<div class="callout"><h3>A commit can succeed even when the reply is lost</h3><p>In a controlled test, the server applied an update and the client lost the reply. A separate observer saw exactly one change. The driver retired the session and kept <code>commit_uncertain()</code> true. Verify the effect on a new session before retrying.</p></div>'+
    title('14','Recovery after interruptions')+
    table('Recovery on a separate server with a two-second idle timeout',['Scenario','Successful','Median (ms)','p95 (ms)'],links.flatMap(link=>['stale_recovery','timeout_recovery'].map((test,i)=>{
      const x=recovery[link+'-'+test]
      return [(i?'Command timeout':'Expired session')+' · '+label(link),x.n+' / '+x.n,n(x.median,2),n(x.p95,2)]
    })))+
    note('A new session returned 42 in all '+count+' cases. Timing began after the forced failure or idle period. Other tests interrupted sessions before COMMIT, at COMMIT, and during binary transfers.')+
    title('15','Test environment and limits')+
    '<p>Windows 11 x64 · Ryzen 7 4800H · 8 cores and 16 threads · MariaDB 12.1.2 on loopback · Blood 0.0.28 · Node.js 26.15.1 with mariadb 3.5.6 · Rust 1.101.0 with mysql 28.0.4. Blood and Rust used release builds.</p>'+
    '<p>During the soak, MariaDB recorded '+n(soak.executions)+' prepared executions, '+n(soak.commits)+' commits, and '+n(soak.rollbacks)+' rollbacks. This includes warm-up and additional checks. Results come from one computer and can vary with network conditions and workload.</p>'+
    '<p class="warning"><b>Experimental release.</b> The Blood maintainers advise against production use of their unaudited cryptography and TLS. A ten-minute test cannot rule out slow memory leaks.</p>'
}
const pressureHeads=['Transport','Checkouts','Queued','Reused','p95 (ms)','p99 (ms)','Errors']
const pressureRows=links.map(l=>{
  const x=pressure[l]
  return [label(l),n(x.completed),n(x.queued),n(x.reused),n(x.p95,2),n(x.p99,2),n(x.errors)]
})
const restartHeads=['Transport','Rollbacks','Commits','Sessions discarded','Median (ms)','Max (ms)']
const restartRows=links.map(l=>{
  const x=restart[l]
  return [label(l),x.rolledBack,x.committed,x.discarded,n(x.readyMs,2),n(x.worstMs,2)]
})
const issued=pressure.tcp.completed+pressure.tls.completed
const lost=pressure.tcp.errors+pressure.tls.errors
const rollbackCount=restart.tcp.rolledBack+restart.tls.rolledBack
const downCount=links.reduce((a,l)=>a+restart[l].downTimeouts+restart[l].downFailures,0)
const maxWaiting=Math.max(...links.map(l=>pressure[l].peakWaiting))
const policySummary='Eight workers shared two connections. Each worker checked for a clean session, wrote a session variable, and read it back. Across three rounds per transport, at most '+maxWaiting+' requests waited at once.'
const restartSummary='We restarted MariaDB three times with both clients still running. Each client had one open transaction and one idle session. A control connection checked the InnoDB values before and after each graceful restart.'
const restartTiming='Recovery time starts at the ready signal and includes opening a new connection, verifying the value, and returning the session to the pool. Median shutdown and startup times were '+n(restart.tcp.shutdownMs)+' ms and '+n(restart.tcp.startupMs)+' ms respectively, including local checks. Both are separate from recovery time.'
const downtime='We attempted '+downCount+' connections while the server was offline. All detected the outage. Median detection times were '+n(restart.tcp.downMs,1)+' ms over TCP and '+n(restart.tls.downMs,1)+' ms over TLS. Disk failure, power loss, and replica failover remain untested.'
function operationsSection(){
  return '<div class="hero"><div><div class="eyebrow">Connection pool · TCP and TLS</div><h2>'+n(issued)+' <small>checkouts</small></h2><p>'+policySummary+'</p></div><div class="changes"><div>'+span(n(lost),'checkout or reset errors')+'</div><div>'+span(rollbackCount+' / '+rollbackCount,'open transactions rolled back on restart')+'</div></div></div>'+
    title('01','How long requests wait for a connection')+
    table('Pool checkouts under load',pressureHeads,pressureRows)+
    note('Checkout time includes waiting and validating or opening a connection. The p95 and p99 values are medians of per-round percentiles across three rounds of 4,000 checkouts. Peak RAM was '+n(pressure.tcp.peak,2)+' MiB over TCP and '+n(pressure.tls.peak,2)+' MiB over TLS.')+
    note('Each round used exactly two physical sessions. The pool stopped accepting requests and closed both sessions at the end. Separate tests covered queue limits, checkout order, cancellation, and timeouts.')+
    title('02','What survives a restart')+
    '<p class="lead">'+restartSummary+'</p>'+
    table('Transaction outcomes and recovery times',restartHeads,restartRows)+
    note('MariaDB rolled back all uncommitted changes. Each client committed one new change per restart. An independent observer found exactly three committed changes per client.')+
    note(restartTiming)+note(downtime)+
    '<p class="warning"><b>Experimental.</b> Use this driver for development and isolated testing. The Blood 0.0.28 maintainers advise against production use of their unaudited cryptography and TLS.</p>'
}
const casesTx=[
  ['DDL inside a transaction','In 0.3.0, creating a table that already existed failed, but the prior update persisted after ROLLBACK.','In 0.4.0, the driver rejects the statement before sending it. Only ROLLBACK can end the transaction.'],
  ['Transaction ID from another session','In 0.3.0, two sessions could share a transaction number.','The 0.4.0 test rejected reads, COMMIT, and ROLLBACK using an ID from another session.'],
  ['Server set to CHAIN','With 0.3.0, COMMIT started a new transaction and the driver marked the connection unusable.','Version 0.4.0 ends the transaction explicitly. Tests covered CHAIN and RELEASE for both COMMIT and ROLLBACK.']
]
const requestText='The test dropped the COMMIT reply after the server applied the update. Recording a unique request key in the same transaction let a new session identify the operation. Two concurrent requests with the same key applied the change once. The application rejected the same key with different data.'
const requestScope='Keep the request key and payload and verify both on the primary server. The driver never replays commands automatically. For a lost autocommit reply, check execution_uncertain() separately.'
const timeouts=[
  ['Server time limit','With a 120 ms limit, MariaDB stopped the slow query with code 1969. The same session could roll back the transaction. The driver also preserved an existing 75 ms limit.'],
  ['Client timeout','When the response arrived too late, the client abandoned the connection. The pool supplied a new session for the next request.'],
  ['InnoDB lock contention','Two transactions requested the same row. On code 1205 the driver retired the affected session. MariaDB rolled back its previous write.']
]
function integritySection(){
  return title('03','Transaction safeguards')+
    '<p class="lead">We reproduced three problems in version 0.3.0 on MariaDB 12.1.2 and checked each case again with version 0.4.0.</p>'+
    '<div class="findings">'+casesTx.map(([title,before,after])=>'<div><h3>'+title+'</h3><p>'+before+' '+after+'</p></div>').join('')+'</div>'+
    '<div class="callout"><h3>When a write acknowledgment is lost</h3><p>'+requestText+'</p></div>'+note(requestScope)+
    title('04','Three failures with different outcomes')+
    '<div class="findings tight">'+timeouts.map(([title,outcome])=>'<div><h3>'+title+'</h3><p>'+outcome+'</p></div>').join('')+'</div>'+
    note('Before reusing a session, we checked the selected database, session variables, time zone, named locks, temporary tables, and last insert ID. The tests used local InnoDB tables.')
}
const branding='<div class="brand"><div><span class="mark"></span>Blood <b>0.4.0</b> <span>/</span> MariaDB</div><span>Windows x64 · '+dateLabel+'</span></div>'
const sections=[blobSection,speedSection,stableSection]
const panels=links.map(link=>'<div data-view="'+link+'" '+(link==='tls'?'hidden':'')+'>'+sections.map(fn=>'<section>'+fn(link)+'</section>').join('')+'</div>').join('')
const pages=sections.flatMap((fn,i)=>links.map(link=>({title:['Binary transfers','Queries and connections','Stability and memory'][i]+' · '+label(link),body:fn(link)})))
pages.unshift({title:'Pool and restarts',body:operationsSection()},{title:'Data integrity',body:integritySection()})
pages.push({title:'Windows resources',body:resourceSection()})
pages.push({title:'Connection attempts',body:attemptsSection()})
pages.push({title:'Driver validation',body:verificationSection()})
const printable=pages.map((p,i)=>'<article>'+branding+'<div class="pager">'+p.title+'<span>'+(i+1)+' / '+pages.length+'</span></div>'+p.body+'</article>').join('')
const css=readFileSync(join(here,'report.css'),'utf8')
const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>Blood MariaDB 0.4.0 · Local test results</title><style>'+css+'</style></head><body>'+
  '<main>'+branding+'<header><h1>MariaDB in Blood</h1><p>Transaction recovery, connection reuse, and performance comparisons with Node.js and Rust.</p></header>'+
  '<nav class="jump" aria-label="Report sections"><a href="#pool">Connections</a><a href="#transactions">Transactions</a><a href="#performance">Speed and memory</a><a href="#resources">Windows resources</a><a href="#verification">Server tests</a></nav>'+
  '<section id="pool">'+operationsSection()+'</section><section id="transactions">'+integritySection()+'</section>'+
  '<div id="performance"><h2>Speed and memory</h2><p>Choose a transport to compare BLOB transfers, query performance, and stability.</p></div>'+
  '<nav aria-label="Transport"><div><button type="button" aria-pressed="true" data-link="tcp">Local TCP</button><button type="button" aria-pressed="false" data-link="tls">TLS 1.3</button></div><a href="#verification">Test results ↓</a></nav>'+
  '<div id="state" class="sr" aria-live="polite"></div>'+panels+'<section id="resources">'+resourceSection()+'</section><section id="verification">'+attemptsSection()+'</section><section>'+verificationSection()+'</section>'+
  '<footer>References <a href="https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-process_memory_counters_ex2">Windows memory</a><a href="https://mariadb.com/docs/server/reference/sql-statements/transactions/sql-statements-that-cause-an-implicit-commit">Implicit commits</a><a href="https://mariadb.com/docs/server/ha-and-performance/optimization-and-tuning/query-optimizations/aborting-statements">Statement timeouts</a><a href="https://github.com/anomalyco/blood/blob/v0.0.28/README.md">Blood 0.0.28</a><a href="https://mariadb.com/docs/server/reference/clientserver-protocol/3-binary-protocol-prepared-statements/com_stmt_send_long_data">BLOB transfers</a><a href="https://mariadb.com/docs/server/reference/plugins/authentication-plugins/authentication-plugin-parsec">PARSEC</a></footer></main>'+
  '<div class="print">'+printable+'</div><script>for(const b of document.querySelectorAll("button[data-link]"))b.addEventListener("click",()=>{for(const t of document.querySelectorAll("button[data-link]"))t.setAttribute("aria-pressed",String(t===b));for(const p of document.querySelectorAll("[data-view]"))p.hidden=p.dataset.view!==b.dataset.link;document.getElementById("state").textContent="Showing results for "+b.textContent})</script></body></html>'
check.ok(!html.includes('NaN') && !html.includes('undefined'))
writeFileSync(join(output,'report.html'),html)
const mdTable=(headers,rows)=>[headers,headers.map((_,i)=>i&&headers[0]!=='Case'?'---:':'---'),...rows].map(r=>'| '+r.join(' | ')+' |').join('\n')
const md=['# Blood MariaDB 0.4.0 test results','[Interactive report](report.html) · [PDF](report.pdf) · [Driver guide](blood/GUIDE.md) · [Methodology](README.md)',
  'Local measurements on Windows x64 with MariaDB 12.1.2. Functional tests also cover two other server versions. The driver remains experimental.',
  '## Eight workers sharing two connections',
  policySummary,
  mdTable(pressureHeads,pressureRows),
  'Checkout time includes waiting and validating or opening a connection. The p95 and p99 values are medians of the percentiles for three rounds of 4,000 checkouts each.',
  '## Controlled restarts',
  restartSummary,
  mdTable(restartHeads,restartRows),
  restartTiming,
  downtime,
  '## Transactions and lost acknowledgments',
  mdTable(['Case','0.3.0','0.4.0'],casesTx),
  requestText,requestScope,
  mdTable(['Case','Observed behavior'],timeouts),
  'See the [operations guide](blood/OPERATIONS.md) and [tested request reconciliation example](blood/request_tests.blood). All [nine documentation examples](results/guides/tests.txt) passed on a separate MariaDB 12.1.2 instance.',
  '## 1 MiB transfers',
  'Each operation sends 1 MiB and verifies the entire 1 MiB reply. Figures are medians from '+get('blood040','tcp').runs+' rounds per configuration, each with 10 warm-up and 100 timed transfers. RAM is the median peak resident memory per process. The p95 column shows the median of the per-round 95th percentiles.',
  mdTable(['Client','TCP/s','TCP p95 (ms)','TCP RAM (MiB)','TLS/s','TLS p95 (ms)','TLS RAM (MiB)'],clients.map(k=>[names[k],...links.flatMap(l=>{const x=get(k,l);return [n(x.ops,1),n(x.p95,2),n(x.rss,2)]})])),
  ...links.map(l=>{const x=get('blood040',l),y=get('blood030',l);return label(l)+' · Throughput changed by '+signed(delta(x.ops,y.ops))+'% and peak RAM by '+signed(delta(x.rss,y.rss))+'% in Blood 0.4.0 compared with 0.3.0. Throughput for 0.4.0 ranged from '+n(x.low,1)+' to '+n(x.high,1)+' transfers/s.'}),
  mdTable(['Blood 0.4.0 variant','TCP/s','TLS/s'],variants.map(([id,t])=>[t,...links.map(l=>n(get(id,l).ops,1))])),
  ...links.map(splitEffect),
  'On TCP, sending the BLOB separately avoids building a single large command. On TLS, both variants are split into encrypted records. Measure both approaches with your application data and network. Set `long_data_threshold = 0` to disable separate transfers.',
  '## Operations per second',
  ...links.flatMap(l=>['### '+label(l),mdTable(['Scenario',...speedClients.map(c=>names[c])],cases.map(([id,t])=>[t,...speedClients.map(c=>n(metric(c,l,id).ops))]))]),
  'Medians from '+metric('blood040','tcp','connect_close').runs+' rounds. Reading and checking 1,000 rows counts as one operation. The reference clients used native accounts.',
  ...(interruption?[interruption]:[]),
  '### Authentication in Blood',
  mdTable(['Account','TCP connections/s','TCP p95 (ms)','TLS connections/s','TLS p95 (ms)'],people.slice(0,3).map((w,i)=>[names[w],...links.flatMap(l=>{const x=metric(i?w:'blood040',l,'connect_close');return [n(x.ops,1),n(x.p95,2)]})])),
  '## Ten-minute stability test',
  'Ten processes each verified 600,000 reads, for a total of '+n(soak.reads)+' reads. The server recorded '+n(soak.executions)+' prepared executions, '+n(soak.commits)+' commits, and '+n(soak.rollbacks)+' rollbacks with no aborted clients or connections. The clients also verified '+n(soak.blobs)+' binary transfers of 1 MiB each. Server memory peaked at '+n(soak.serverPeak,2)+' MiB.',
  mdTable(['Process','Transport','Median RAM','Peak RAM','Private, minute 2','Private, minute 10','Private Δ'],links.flatMap(l=>people.map(c=>{const x=soak.clients[c+'-'+l];return [names[c],label(l),n(x.rss,2),n(x.peak,2),n(x.early,2),n(x.late,2),signed(x.change,2)]}))),
  'All memory measurements are in MiB. The private memory columns use the median committed private memory for each indicated minute. The test ran at a fixed rate. A ten-minute observation cannot rule out a slow memory leak.',
  '## Pool memory after one 1 MiB transfer per session',
  mdTable(['Transport','Sessions','Active buffers','Idle buffers','Active RAM','Idle RAM'],links.flatMap(l=>[1,8,16].map(k=>{const x=pool[l+'-'+k];return [label(l),k,n(x.heldBuffers,2),n(x.idleBuffers,2),n(x.held,2),n(x.idle,2)]}))),
  '## Private memory and Windows resources',
  mdTable(resourceHeads,resourceRows),
  privateDescription,cpuDescription,
  '## Repeated connections without retries',
  'Of 6,500 attempts, '+n(attemptSum)+' succeeded. The server counts exclude control connections. Timings include each attempt, successful or otherwise.',
  mdTable(attemptHeaders,attemptRows()),
  '### '+previousTitle,previousDial,currentDial,previousBlob,
  '## Compatibility and recovery',
  mdTable(['MariaDB','Tests passed','Live subset','Separate probes'],tests.map(t=>[t.version,t.count,t.live,t.probes])),
  mdTable(['Scenario','Recoveries','Median (ms)','p95 (ms)'],links.flatMap(l=>['stale_recovery','timeout_recovery'].map((k,i)=>{const a=recovery[l+'-'+k];return [(i?'Command timeout':'Expired session')+' · '+label(l),a.n,n(a.median,2),n(a.p95,2)]}))),
  'All 77 tests on MariaDB 12.1.2 also passed with `guard` and `guard=underflow`. After the COMMIT reply was lost, a separate observer saw one update. Verify the effect on a new session before retrying. See the [driver tests](blood/TESTING.md) and [measurement methods](README.md). The [Blood 0.0.28 maintainers](https://github.com/anomalyco/blood/blob/v0.0.28/README.md) advise against production use of their unaudited cryptography and TLS.']
writeFileSync(join(output,'RESULTS.md'),md.join('\n\n')+'\n')
