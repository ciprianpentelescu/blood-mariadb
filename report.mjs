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
const interruption=failures.length?'În seria finală am repetat integral '+failures.length+' procese de măsurare după expirarea timpului de conectare. Am păstrat toate încercările în results/speed/interruptions.csv.':''
const measuredAt=Number(readFileSync(join(output,'results/soak/server.csv'),'utf8').trim().split(/\r?\n/)[1].split(',')[0])
const dateLabel=new Date(measuredAt).toLocaleDateString('ro-RO',{day:'numeric',month:'long',year:'numeric',timeZone:'Europe/Bucharest'})
const n=(x,d=0)=>x.toLocaleString('ro-RO',{minimumFractionDigits:d,maximumFractionDigits:d,useGrouping:'always'})
const signed=(x,d=1)=>(x>0?'+':'')+n(x,d)
const delta=(x,y)=>(x/y-1)*100
const clients=['blood040','blood030','node','rust']
const people=['native','ed25519','parsec','node','rust']
const colors={blood040:'green',blood030:'old',native:'green',rust:'copper',node:'blue',ed25519:'purple',parsec:'rose'}
const names={blood040:'Blood 0.4.0',blood030:'Blood 0.3.0',native:'Blood · nativ',ed25519:'Blood · Ed25519',parsec:'Blood · PARSEC',rust:'Rust',node:'Node.js'}
const links=['tcp','tls']
const label=x=>x==='tcp'?'TCP local':'TLS 1.3'
const get=(client,link)=>blobs[client+'-'+link]
const metric=(client,link,what)=>speed[[client,link,what].join('-')]
const spot=k=>'<span class="who '+colors[k]+'"><i></i>'+names[k]+'</span>'
const table=(caption,headers,rows,cls='')=>'<div class="table-wrap"><table class="'+cls+'"><caption>'+caption+'</caption><thead><tr>'+headers.map(x=>'<th scope="col">'+x+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr><th scope="row">'+r[0]+'</th>'+r.slice(1).map((x,i)=>'<td data-label="'+headers[i+1].replace(/<[^>]+>/g,'')+'">'+x+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
const title=(number,name)=>'<div class="sub"><span>'+number+'</span><h2>'+name+'</h2></div>'
const note=x=>'<p class="note">'+x+'</p>'
const span=(value,unit)=>'<b>'+value+'</b> '+unit
const cases=[['connect_close','Deschidere și închidere'],['checkout_select_reset','Pool, citire și resetare'],['ping','PING'],['select_cached','SELECT cu reutilizare'],['select_uncached','SELECT fără reutilizare'],['primary_key','Căutare după cheie'],['rows_1000','Citire a 1.000 de rânduri'],['blob_64k','Transfer de 64 KiB'],['parallel1','Citiri cu 1 lucrător'],['parallel2','Citiri cu 2 lucrători'],['parallel4','Citiri cu 4 lucrători'],['parallel8','Citiri cu 8 lucrători']]
const speedClients=['blood040','node','rust']
const variants=[['blood040','Modelul SQL inițial'],['inline','Modelul SQL, BLOB inclus în comandă'],['changed','Parametru care se schimbă'],['moved','Parametru care se schimbă, scalar_blob'],['bound','Parametru constant, reutilizat']]
function bar(c,v,max){
  return '<span class="measure '+colors[c]+'"><i style="width:'+((100*v)/max).toFixed(2)+'%"></i><b>'+n(v,1)+'</b></span>'
}
function blobsTable(link){
  const max=Math.max(...clients.map(c=>get(c,link).ops))
  return table('Transferuri de 1 MiB prin '+label(link),['Client','Transferuri/s','Interval','p95 (ms)','RAM (MiB)','Privat (MiB)'],clients.map(c=>{
    const v=get(c,link)
    return [spot(c),bar(c,v.ops,max),n(v.low,1)+'–'+n(v.high,1),n(v.p95,2),n(v.rss,2),n(v.commit,2)]
  }),'comparison')
}
function variantsTable(link){
  return table('Metode de transmitere și conversie în Blood',['Blood 0.4.0','Transferuri/s','p95 (ms)','RAM (MiB)'],variants.map(([c,t])=>{
    const v=get(c,link)
    return [t,n(v.ops,1),n(v.p95,2),n(v.rss,2)]
  }),'variants')
}
function splitEffect(link){
  const cur=get('blood040',link),off=get('inline',link)
  const advantage=delta(cur.ops,off.ops), pct=n(Math.abs(advantage),1)
  const count=cur.rates.filter((v,i)=>v>off.rates[i]).length
  return 'Pe '+label(link)+', transmiterea separată a BLOB-ului a '+(advantage>=0?'crescut':'redus')+
    ' mediana vitezei cu '+pct+'% față de includerea lui în comandă, la aceeași versiune 0.4.0. '+
    'A fost mai rapidă în '+count+' din '+cur.runs+' runde. Serverul a înregistrat '+cur.longData+
    ' comenzi de trimitere separată la Blood, '+get('node',link).longData+' la Node.js și '+get('rust',link).longData+' la Rust, în mediană pe proces, inclusiv încălzirea.'
}
function blobSection(link){
  const v=get('blood040',link),old=get('blood030',link),node=get('node',link)
  const wins=v.rates.filter((x,i)=>x>node.rates[i]).length
  const winner=clients.toSorted((a,b)=>get(b,link).ops-get(a,link).ops)[0]
  return '<div class="hero"><div><div class="eyebrow">'+label(link)+' · BLOB de 1 MiB</div><h2>'+n(v.ops,1)+' <small>transferuri/s</small></h2><p>Fiecare operație trimite 1 MiB și verifică blocul primit înapoi. '+names[winner]+' a avut cea mai mare mediană.</p></div><div class="changes"><div>'+span(signed(delta(v.ops,old.ops))+'%','viteză față de 0.3.0')+'</div><div>'+span(signed(delta(v.rss,old.rss))+'%','RAM de vârf față de 0.3.0')+'</div></div></div>'+
    title('05','Transfer și memorie')+blobsTable(link)+
    note('Mediane din '+v.runs+' runde cu procese noi, câte 10 transferuri de încălzire și 100 măsurate. Intervalul arată cel mai lent și cel mai rapid rezultat de rundă. Blood 0.4.0 a depășit Node.js în '+wins+' din '+v.runs+' runde și versiunea Blood 0.3.0 în '+v.rates.filter((x,i)=>x>old.rates[i]).length+' din '+v.runs+'. Intervalele celor două versiuni Blood se suprapun.')+
    note('RAM este mediana vârfurilor de memorie rezidentă ale proceselor. Coloana Privat arată mediana vârfurilor de memorie privată angajată de Windows. Acești indicatori au semnificații diferite și nu se adună. p95 este mediana percentilelor 95 calculate în fiecare rundă.')+
    title('06','Ce schimbă modul de trimitere')+variantsTable(link)+
    note(splitEffect(link))+
    note('Comparația principală păstrează modelul SQL folosit în 0.3.0. Rândul următor dezactivează trimiterea separată. Ultimele trei folosesc o instrucțiune pregătită o singură dată. Pentru date variabile, fiecare operație modifică începutul, mijlocul și sfârșitul blocului. Toți clienții verifică integral rezultatul.')
}
function speedTable(link){
  return table('Viteză în operații pe secundă prin '+label(link),['Operații pe secundă',...speedClients.map(spot)],cases.map(([id,t])=>{
    const vals=speedClients.map(c=>metric(c,link,id).ops)
    return [t,...vals.map(x=>x===Math.max(...vals)?'<strong>'+n(x)+'</strong>':n(x))]
  }))
}
function authTable(link){
  return table('Deschidere și închidere a unei sesiuni Blood',['Cont','Conectări/s','p50 (ms)','p95 (ms)'],people.slice(0,3).map((who,i)=>{
    const v=metric(i?who:'blood040',link,'connect_close')
    return [spot(who),n(v.ops,1),n(v.p50,2),n(v.p95,2)]
  }))
}
function speedSection(link){
  const r=metric('blood040',link,'connect_close').runs
  return title('07','Conexiuni și interogări')+speedTable(link)+
    note('Mediane din '+r+' runde separate pe fiecare client, cu autentificare nativă. Sunt evidențiate cele mai mari valori din fiecare rând. O operație cu 1.000 de rânduri include verificarea tuturor rândurilor. În paralel, fiecare lucrător face 10.000 de citiri.')+
    (interruption?note(interruption):'')+
    title('08','Costul autentificării')+authTable(link)+
    note('100 de sesiuni fizice noi pe rundă. Conectarea include autentificarea, inițializarea și închiderea. Folosește o sesiune persistentă sau un pool pentru cereri repetate. PARSEC este disponibil în MariaDB de la 11.6. În acest driver, Ed25519 cere o parolă de exact 32 de octeți în UTF-8.')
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
      return '<svg class="'+klass+'" viewBox="0 0 '+width+' 230" role="img" aria-label="Memoria proceselor în cele zece minute de test pe '+label(link)+'">'+grid+marks+lines+'</svg>'
  }
  return '<figure><figcaption>RAM rezidentă în MiB · 10 minute, mediane la 10 secunde</figcaption>'+svg(820,'wide')+svg(368,'small')+'<div class="legend">'+people.map(spot).join('')+'</div></figure>'
}
function stableTable(link){
  return table('Memorie și latențe la ritm fix',['Proces','RAM mediană','RAM de vârf','Δ privat','p95 (ms)'],people.map(k=>{
    const x=soak.clients[k+'-'+link]
    return [spot(k),n(x.rss,2),n(x.peak,2),signed(x.change,2),n(x.medianP95,3)]
  }))
}
function poolTable(link) {
  return table('Pool după transferul unui BLOB de 1 MiB pe fiecare conexiune',['Sesiuni','Buffere active','Buffere în repaus','RAM activă','RAM în repaus'],[1,8,16].map(k=>{
    const x=pool[link+'-'+k]
    return [k,n(x.heldBuffers,2),n(x.idleBuffers,2),n(x.held,2),n(x.idle,2)]
  }))
}
function stableSection(link) {
  return title('09','Stabilitate timp de 10 minute')+
    '<p class="lead">'+n(soak.reads)+' de citiri verificate în zece procese, fără conexiuni abandonate. Fiecare proces a menținut ritmul de 1.000 de citiri pe secundă și a verificat câte un BLOB diferit la fiecare 10 secunde.</p>'+
    chart(link)+stableTable(link)+
    note('Valorile de memorie sunt în MiB. Δ privat compară mediana memoriei private angajate în minutul 10 cu cea din minutul 2. p95 este mediana valorilor p95 din cele 600 de loturi de citiri. Liniile Blood se pot suprapune. Serverul a fost măsurat separat și a avut un vârf de '+n(soak.serverPeak,1)+' MiB RAM.')+
    title('10','Ce rămâne în pool')+poolTable(link)+
    note('Valori în MiB. Fiecare sesiune a transferat 1 MiB înainte de returnarea în pool. Bufferele acoperă doar recepția protocolului SQL. RAM include și biblioteca TLS, alocatorul și restul procesului. Cele două faze au fost eșantionate la aproximativ 100 ms.')
}
const resourceHeads=['Proces','Legătură','RAM','RAM privată','Angajată','CPU (s)','Handle-uri']
const resourceRows=links.flatMap(link=>people.map(k=>{
  const x=soak.clients[k+'-'+link]
  return [names[k],link.toUpperCase(),n(x.rss,2),n(x.privateRss,2),n(x.privateCommit,2),n(x.cpu,2),n(x.earlyHandles,1)+' → '+n(x.lateHandles,1)]
}))
const privateDescription='RAM reprezintă memoria rezidentă totală a procesului, inclusiv paginile partajate. RAM privată arată doar paginile rezidente proprii. Memoria privată angajată de Windows poate include pagini nerezidente. Valorile sunt mediane în MiB. Nu le aduna.'
const cpuDescription='Coloana CPU arată secundele de procesor consumate de toate firele procesului client în testul de zece minute. Coloana finală compară numărul median de resurse Windows deschise în minutul 2 și în minutul 10. Acesta include și alte resurse în afara conexiunilor.'
function resourceSection(){
  const peak=Math.max(...people.map(key=>soak.clients[key+'-tcp'].privateRss))
  const v=soak.clients['native-tcp']
  return title('11','Câtă memorie ocupă fiecare proces')+
    '<p class="lead">Fiecare client a verificat 600.000 de citiri cu patru lucrători, o sesiune pentru tranzacții și o țintă de 1.000 de citiri pe secundă. Valorile includ biblioteca, mediul de execuție și datele clientului de test.</p>'+
    table('RAM și resurse în Windows, probă de 10 minute',resourceHeads,resourceRows)+
    note(privateDescription)+note(cpuDescription)+
    '<div class="callout"><h3>Memoria rezidentă privată prin TCP</h3><div class="rss-bars">'+people.map(k=>'<div>'+spot(k)+bar(k,soak.clients[k+'-tcp'].privateRss,peak)+'</div>').join('')+'</div><p>În proba cu autentificare nativă, procesul Blood a folosit '+n(v.privateRss,2)+' MiB de RAM privată dintr-un total rezident de '+n(v.rss,2)+' MiB.</p></div>'+
    note('MariaDB a rulat într-un proces separat, cu o mediană de '+n(soak.serverRss,2)+' MiB RAM, inclusiv '+n(soak.serverPrivateRss,2)+' MiB rezidenți privați. Memoria privată angajată a serverului a avut mediana de '+n(soak.serverCommit,2)+' MiB.')+
    note('Înregistrări la aproximativ o secundă, pe un singur calculator. Primele probe ale fiecărui proces pot include încălzirea. Fluctuațiile mici nu demonstrează prezența sau absența unei pierderi de memorie.')
}
const attemptRows=()=>people.flatMap(c=>links.map(l=>{
  const v=data.attempts[c+'-'+l]
  return [names[c],label(l),n(v.ok)+' / '+n(v.count),n(v.seen),n(v.p95,2),n(v.max,2)]
}))
const attemptSum=Object.values(data.attempts).reduce((a,r)=>a+r.ok,0)
const attemptHeaders=['Client','Transport','Reușite','La server','p95 (ms)','Max. (ms)']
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
const previousTitle='De ce apăreau '+n(prevRate('blood','connect_close'))+' de conectări pe secundă'
const previousDial='În seria din 0.2.0, unele conectări TCP pe Windows așteptau aproape 15 ms până când socketul putea fi folosit pentru scriere. Într-o probă separată cu '+n(+stage.samples)+' de cicluri, conectarea a consumat '+n(+stage.dial_ms,1)+' din '+n(+stage.total_ms,1)+' ms. Inițializarea sesiunii a durat '+n(+stage.session_ms,1)+' ms în total.'
const currentDial='MariaDB trimite primul mesaj. Din 0.2.1, pe Windows, driverul îi acordă până la 5 ms pentru a sosi, apoi verifică starea conexiunii. În cele trei runde noi, 0.4.0 a avut o mediană de '+n(metric('blood040','tcp','connect_close').ops)+' cicluri/s pe TCP. Seriile istorice au fost măsurate separat.'
const previousBlob='La 1 MiB pe TCP, Node.js obținea '+n(prevRate('node','blob_1m'),1)+' transferuri/s în seria inițială, iar Blood 0.2.0 obținea '+n(prevRate('blood','blob_1m'),1)+'. Atunci, Blood includea blocul în comanda de execuție. Am izolat costul în 0.4.0, schimbând numai modul de trimitere. Mediana a fost '+n(get('inline','tcp').ops,1)+' transferuri/s cu blocul inclus și '+n(get('blood040','tcp').ops,1)+' cu blocul trimis separat. Pentru TLS, efectul a fost diferit. Vezi secțiunea 06.'
function attemptsSection(){
  return title('12','Ce se întâmplă la conectări repetate')+
    '<p class="lead">Într-o probă separată au reușit '+n(attemptSum)+' din 6.500 de conectări fizice. Am păstrat durata și rezultatul fiecărei încercări și am verificat atât ID-urile de sesiune, cât și contoarele MariaDB.</p>'+
    table('Test separat de conectări succesive',attemptHeaders,attemptRows())+
    note('Fiecare client a deschis 1.000 de conexiuni TCP și 300 prin TLS. Contorul de conexiuni al serverului exclude, în tabel, sesiunea de control și citirea de monitorizare. Fiecare ID de sesiune reușită a fost verificat. Sunt prezentate latențele tuturor încercărilor, fără repetare.')+
    (interruption?'<div class="callout"><h3>Incidente în seriile de viteză</h3><p>'+interruption+'</p></div>':'')+
    note('Proba de zece minute păstrează sesiunile deja create. Deschiderea repetată a unor sesiuni noi măsoară un risc diferit. În proba de repornire, încercările efectuate intenționat cu serverul oprit sunt raportate separat.')+
    '<div class="callout"><h3>'+previousTitle+'</h3><p>'+previousDial+'</p><p>'+currentDial+'</p></div>'+
    note(previousBlob)
}
function verificationSection() {
  const count=Object.values(recovery).reduce((a,v)=>a+v.n,0)
  return title('13','Ce s-a verificat pe server')+
    table('Testele funcționale și conectările independente',['MariaDB','Offline','Pe server','Total','Conectări separate'],tests.map(x=>[x.version,22,x.live,x.count+' / '+x.count,x.probes]))+
    note('Probele au returnat valoarea 42 pe TCP și TLS pentru fiecare metodă acceptată. Pe MariaDB 12.1.2, toate cele 77 de teste au trecut și în modurile de protecție a memoriei guard și guard=underflow. Au fost testate și parole greșite, metode nepotrivite, un certificat cu nume diferit, limita de memorie și valori binare mai mari de 16 MiB. Separat, au trecut cele nouă teste extrase din documentație.')+
    '<div class="callout"><h3>O confirmare pierdută poate ascunde un COMMIT reușit</h3><p>Într-un test controlat, serverul a aplicat actualizarea, iar clientul a pierdut răspunsul. Un observator separat a găsit exact o modificare. Driverul a marcat sesiunea inutilizabilă și a păstrat <code>commit_uncertain()</code> activ. Verifică operațiunea pe o sesiune nouă înainte să o repeți.</p></div>'+
    title('14','Recuperarea după întreruperi')+
    table('Recuperare pe un server separat cu expirare la două secunde',['Situație','Reușite','Mediană (ms)','p95 (ms)'],links.flatMap(link=>['stale_recovery','timeout_recovery'].map((test,i)=>{
      const x=recovery[link+'-'+test]
      return [(i?'Depășirea timpului':'Sesiune expirată')+' · '+label(link),x.n+' / '+x.n,n(x.median,2),n(x.p95,2)]
    })))+
    note('În toate cele '+count+' de cazuri, o sesiune nouă a returnat corect 42. Cronometrarea începe după eroarea forțată sau după perioada de inactivitate. Celelalte teste au întrerupt sesiuni înainte de COMMIT, la COMMIT și în timpul trimiterii datelor binare.')+
    title('15','Domeniul măsurătorilor')+
    '<p>Windows 11 x64 · Ryzen 7 4800H · 8 nuclee și 16 fire · MariaDB 12.1.2 pe loopback · Blood 0.0.28 · Node.js 26.15.1 cu mariadb 3.5.6 · Rust 1.101.0 cu mysql 28.0.4. Blood și Rust au fost compilate în modul release.</p>'+
    '<p>În proba de stabilitate, serverul a numărat '+n(soak.executions)+' execuții pregătite, '+n(soak.commits)+' COMMIT și '+n(soak.rollbacks)+' ROLLBACK. Totalul include încălzirea și verificările suplimentare. Datele provin dintr-o singură mașină. Rezultatele pot varia în rețea și sub altă sarcină.</p>'+
    '<p class="warning"><b>Versiune experimentală.</b> Proiectul Blood descrie criptografia și TLS ca neauditate și recomandă evitarea lor în producție. Zece minute de testare nu pot exclude toate pierderile de memorie.</p>'
}
const pressureHeads=['Transport','Preluări','În coadă','Reutilizări','p95 (ms)','p99 (ms)','Erori']
const pressureRows=links.map(l=>{
  const x=pressure[l]
  return [label(l),n(x.completed),n(x.queued),n(x.reused),n(x.p95,2),n(x.p99,2),n(x.errors)]
})
const restartHeads=['Transport','Anulări','Confirmări','Sesiuni eliminate','Mediană (ms)','Max. (ms)']
const restartRows=links.map(l=>{
  const x=restart[l]
  return [label(l),x.rolledBack,x.committed,x.discarded,n(x.readyMs,2),n(x.worstMs,2)]
})
const issued=pressure.tcp.completed+pressure.tls.completed
const lost=pressure.tcp.errors+pressure.tls.errors
const rollbackCount=restart.tcp.rolledBack+restart.tls.rolledBack
const downCount=links.reduce((a,l)=>a+restart[l].downTimeouts+restart[l].downFailures,0)
const maxWaiting=Math.max(...links.map(l=>pressure[l].peakWaiting))
const policySummary='Opt lucrători au împărțit două conexiuni. Fiecare a verificat că sesiunea primită era curată, a scris o variabilă proprie și a recitit-o. În cele trei runde pe fiecare transport, cel mult '+maxWaiting+' cereri au așteptat simultan un loc.'
const restartSummary='Am repornit de trei ori instanța MariaDB prin oprire controlată, cu doi clienți rămași în funcțiune. Fiecare avea o tranzacție deschisă și o sesiune în repaus. O conexiune de control a verificat valorile din InnoDB înainte și după fiecare repornire.'
const restartTiming='Timpul include obținerea unei conexiuni noi, citirea de control și returnarea în pool după semnalul de disponibilitate. Oprirea și pornirea sunt separate. Medianele au fost '+n(restart.tcp.shutdownMs)+' ms la oprire și '+n(restart.tcp.startupMs)+' ms la pornire, inclusiv verificările locale.'
const downtime='În timpul opririlor am încercat intenționat '+downCount+' conectări. Toate au raportat indisponibilitatea, în mediană după '+n(restart.tcp.downMs,1)+' ms prin TCP și '+n(restart.tls.downMs,1)+' ms prin TLS. Testul acoperă reporniri controlate. Avariile de disc, întreruperile de curent și comutarea la o replică rămân neverificate.'
function operationsSection(){
  return '<div class="hero"><div><div class="eyebrow">Pool de conexiuni · TCP și TLS</div><h2>'+n(issued)+' <small>preluări</small></h2><p>'+policySummary+'</p></div><div class="changes"><div>'+span(n(lost),'erori la preluare sau resetare')+'</div><div>'+span(rollbackCount+' / '+rollbackCount,'tranzacții anulate la repornire')+'</div></div></div>'+
    title('01','Cât așteaptă o cerere pentru o conexiune')+
    table('Preluări sub sarcină',pressureHeads,pressureRows)+
    note('Preluarea include așteptarea, verificarea conexiunii sau deschiderea ei. Pentru p95 și p99 am folosit mediana percentilelor din trei runde de 4.000 de preluări. Procesele au atins '+n(pressure.tcp.peak,2)+' MiB RAM prin TCP și '+n(pressure.tls.peak,2)+' MiB prin TLS.')+
    note('Fiecare rundă a folosit exact două sesiuni fizice. La final, pool-ul a oprit admiterea cererilor și a închis ambele sesiuni. Am verificat separat limita cozii, ordinea de preluare, anularea și expirarea cererilor.')+
    title('02','Ce rămâne după o repornire')+
    '<p class="lead">'+restartSummary+'</p>'+
    table('Rezultatul tranzacțiilor și timpul de recuperare',restartHeads,restartRows)+
    note('Modificările neconfirmate au dispărut. La fiecare revenire, fiecare client a scris o singură modificare nouă. Un observator a găsit exact trei modificări confirmate pentru fiecare client.')+
    note(restartTiming)+note(downtime)+
    '<p class="warning"><b>Utilizare experimentală.</b> Pentru dezvoltare și medii de test. Autorii Blood 0.0.28 avertizează că implementările criptografice și TLS sunt neauditate și recomandă evitarea lor în producție.</p>'
}
const casesTx=[
  ['Comandă DDL într-o tranzacție','Pe 0.3.0, crearea unui tabel deja existent a eșuat, însă actualizarea anterioară a rămas salvată după ROLLBACK.','Pe 0.4.0, driverul refuză comanda înainte de trimitere. Doar ROLLBACK poate încheia tranzacția.'],
  ['Identificator de pe altă sesiune','În 0.3.0, două sesiuni puteau avea tranzacții cu același număr.','În proba cu 0.4.0, citirea, COMMIT și ROLLBACK cu identificatorul altei sesiuni au fost refuzate.'],
  ['Server configurat cu CHAIN','Cu 0.3.0, COMMIT pornea automat altă tranzacție și conexiunea era marcată ca nesigură.','0.4.0 încheie explicit tranzacția. Au fost verificate atât CHAIN, cât și RELEASE, la COMMIT și ROLLBACK.']
]
const requestText='Am eliminat răspunsul real la COMMIT după ce serverul a aplicat actualizarea. O cheie unică, înregistrată în aceeași tranzacție cu modificarea, a permis recunoașterea cererii pe o sesiune nouă. Două cereri simultane cu aceeași cheie au aplicat operația o singură dată. O cheie refolosită cu alte date a fost refuzată.'
const requestScope='Aplicația trebuie să păstreze cheia și datele cererii și să le verifice pe serverul principal. Driverul nu repetă automat comenzile. O pierdere a confirmării în modul autocommit poate fi detectată separat prin execution_uncertain().'
const timeouts=[
  ['Limită pe server','Cu o limită de 120 ms, MariaDB a oprit interogarea lentă și a trimis codul 1969. Am putut anula tranzacția pe aceeași sesiune. O limită existentă de 75 ms a fost păstrată.'],
  ['Timp depășit pe client','Când răspunsul nu a sosit la timp, clientul a renunțat la conexiune. La următoarea cerere, pool-ul a livrat o sesiune nouă.'],
  ['Blocare InnoDB','Două tranzacții au cerut același rând. La codul 1205, driverul a retras sesiunea afectată. Scrierea anterioară din acea tranzacție a fost anulată.']
]
function integritySection(){
  return title('03','Protecții pentru tranzacții')+
    '<p class="lead">Am reprodus trei probleme cu versiunea 0.3.0 pe MariaDB 12.1.2 și am verificat rezultatul pe versiunea curentă.</p>'+
    '<div class="findings">'+casesTx.map(([title,before,after])=>'<div><h3>'+title+'</h3><p>'+before+' '+after+'</p></div>').join('')+'</div>'+
    '<div class="callout"><h3>Când se pierde confirmarea unei scrieri</h3><p>'+requestText+'</p></div>'+note(requestScope)+
    title('04','Trei erori cu efecte diferite')+
    '<div class="findings tight">'+timeouts.map(([title,outcome])=>'<div><h3>'+title+'</h3><p>'+outcome+'</p></div>').join('')+'</div>'+
    note('Înainte de reutilizare, am verificat separat baza selectată, variabilele de sesiune, fusul orar, blocările nominale, tabelele temporare și ultimul ID inserat. Testele au folosit InnoDB pe aceeași mașină.')
}
const branding='<div class="brand"><div><span class="mark"></span>Blood <b>0.4.0</b> <span>/</span> MariaDB</div><span>Windows x64 · '+dateLabel+'</span></div>'
const sections=[blobSection,speedSection,stableSection]
const panels=links.map(link=>'<div data-view="'+link+'" '+(link==='tls'?'hidden':'')+'>'+sections.map(fn=>'<section>'+fn(link)+'</section>').join('')+'</div>').join('')
const pages=sections.flatMap((fn,i)=>links.map(link=>({title:['Transferuri binare','Interogări și conectări','Stabilitate și memorie'][i]+' · '+label(link),body:fn(link)})))
pages.unshift({title:'Pool și reporniri',body:operationsSection()},{title:'Integritatea datelor',body:integritySection()})
pages.push({title:'Resurse Windows',body:resourceSection()})
pages.push({title:'Conectări individuale',body:attemptsSection()})
pages.push({title:'Validarea driverului',body:verificationSection()})
const printable=pages.map((p,i)=>'<article>'+branding+'<div class="pager">'+p.title+'<span>'+(i+1)+' / '+pages.length+'</span></div>'+p.body+'</article>').join('')
const css=readFileSync(join(here,'report.css'),'utf8')
const html='<!doctype html><html lang="ro"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><title>Blood 0.4.0 pentru MariaDB · rezultate locale</title><style>'+css+'</style></head><body>'+
  '<main>'+branding+'<header><h1>MariaDB în Blood</h1><p>Tranzacții întrerupte, conexiuni refolosite și măsurători comparative cu Node.js și Rust.</p></header>'+
  '<nav class="jump" aria-label="Secțiuni"><a href="#pool">Conexiuni</a><a href="#tranzactii">Tranzacții</a><a href="#viteza">Viteză și memorie</a><a href="#resurse">Resurse Windows</a><a href="#verificare">Testele pe server</a></nav>'+
  '<section id="pool">'+operationsSection()+'</section><section id="tranzactii">'+integritySection()+'</section>'+
  '<div id="viteza"><h2>Viteză și memorie</h2><p>Alege tipul conexiunii pentru a compara transferul BLOB, interogările și stabilitatea.</p></div>'+
  '<nav aria-label="Transport"><div><button type="button" aria-pressed="true" data-link="tcp">TCP local</button><button type="button" aria-pressed="false" data-link="tls">TLS 1.3</button></div><a href="#verificare">Rezultatele testelor ↓</a></nav>'+
  '<div id="state" class="sr" aria-live="polite"></div>'+panels+'<section id="resurse">'+resourceSection()+'</section><section id="verificare">'+attemptsSection()+'</section><section>'+verificationSection()+'</section>'+
  '<footer>Documentație <a href="https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-process_memory_counters_ex2">RAM în Windows</a><a href="https://mariadb.com/docs/server/reference/sql-statements/transactions/sql-statements-that-cause-an-implicit-commit">Commit implicit</a><a href="https://mariadb.com/docs/server/ha-and-performance/optimization-and-tuning/query-optimizations/aborting-statements">Timp de execuție</a><a href="https://github.com/anomalyco/blood/blob/v0.0.28/README.md">Blood 0.0.28</a><a href="https://mariadb.com/docs/server/reference/clientserver-protocol/3-binary-protocol-prepared-statements/com_stmt_send_long_data">Transfer BLOB</a><a href="https://mariadb.com/docs/server/reference/plugins/authentication-plugins/authentication-plugin-parsec">PARSEC</a></footer></main>'+
  '<div class="print">'+printable+'</div><script>for(const b of document.querySelectorAll("button[data-link]"))b.addEventListener("click",()=>{for(const t of document.querySelectorAll("button[data-link]"))t.setAttribute("aria-pressed",String(t===b));for(const p of document.querySelectorAll("[data-view]"))p.hidden=p.dataset.view!==b.dataset.link;document.getElementById("state").textContent="Rezultate pentru "+b.textContent})</script></body></html>'
check.ok(!html.includes('NaN') && !html.includes('undefined'))
writeFileSync(join(output,'raport.html'),html)
const mdTable=(headers,rows)=>[headers,headers.map((_,i)=>i&&headers[0]!=='Caz'?'---:':'---'),...rows].map(r=>'| '+r.join(' | ')+' |').join('\n')
const md=['# Blood 0.4.0 pentru MariaDB','[Raport interactiv](raport.html) · [PDF](raport.pdf) · [Ghidul driverului](blood/GHID.md)',
  'Date locale pe Windows x64, cu MariaDB 12.1.2. Testele funcționale acoperă încă două versiuni de server. Driverul rămâne experimental.',
  '## Opt lucrători pe două conexiuni',
  policySummary,
  mdTable(pressureHeads,pressureRows),
  'Timpul măsurat până la obținerea unei conexiuni include așteptarea, verificarea conexiunii sau deschiderea ei. Pentru p95 și p99 am folosit mediana percentilelor din trei runde. Fiecare rundă include 4.000 de preluări.',
  '## Reporniri controlate',
  restartSummary,
  mdTable(restartHeads,restartRows),
  restartTiming,
  downtime,
  '## Tranzacții și confirmări pierdute',
  mdTable(['Caz','0.3.0','0.4.0'],casesTx),
  requestText,requestScope,
  mdTable(['Caz','Efect măsurat'],timeouts),
  'Vezi [ghidul de operare](blood/OPERARE.md) și [exemplul verificat de reconciliere](blood/request_tests.blood). Pe o instanță separată de MariaDB 12.1.2 au trecut [toate cele nouă teste extrase din documentație](results/guides/tests.txt).',
  '## Transfer de 1 MiB',
  'Fiecare operație trimite 1 MiB și verifică integral rezultatul de 1 MiB. Mediane din '+get('blood040','tcp').runs+' runde per combinație. În fiecare rundă s-au executat 10 operații de încălzire și 100 măsurate. RAM este mediana vârfurilor de memorie rezidentă. p95 este mediana valorilor p95 din runde.',
  mdTable(['Client','TCP/s','p95 TCP (ms)','RAM (MiB)','TLS/s','p95 TLS (ms)','RAM TLS (MiB)'],clients.map(k=>[names[k],...links.flatMap(l=>{const x=get(k,l);return [n(x.ops,1),n(x.p95,2),n(x.rss,2)]})])),
  ...links.map(l=>{const x=get('blood040',l),y=get('blood030',l);return label(l)+' · Viteză '+signed(delta(x.ops,y.ops))+'%, RAM '+signed(delta(x.rss,y.rss))+'% pentru Blood 0.4.0 față de 0.3.0. Intervalul de viteză al versiunii noi a fost '+n(x.low,1)+'–'+n(x.high,1)+' transferuri/s.'}),
  mdTable(['Variantă Blood 0.4.0','TCP/s','TLS/s'],variants.map(([id,t])=>[t,...links.map(l=>n(get(id,l).ops,1))])),
  ...links.map(splitEffect),
  'Pe TCP, trimiterea separată evită formarea unei singure comenzi mari. Pe TLS, ambele variante sunt oricum împărțite în înregistrări criptate. Diferențele dintre cele două transporturi trebuie evaluate cu datele și rețeaua aplicației. Pentru a dezactiva trimiterea separată setează `long_data_threshold = 0`.',
  '## Operații pe secundă',
  ...links.flatMap(l=>['### '+label(l),mdTable(['Scenariu',...speedClients.map(c=>names[c])],cases.map(([id,t])=>[t,...speedClients.map(c=>n(metric(c,l,id).ops))]))]),
  'Mediane pe '+metric('blood040','tcp','connect_close').runs+' runde. O citire de 1.000 de rânduri reprezintă o singură operație. Pentru clienții de referință s-au folosit conturi native.',
  ...(interruption?[interruption]:[]),
  '### Autentificare în Blood',
  mdTable(['Cont','Conectări/s TCP','p95 TCP (ms)','Conectări/s TLS','p95 TLS (ms)'],people.slice(0,3).map((w,i)=>[names[w],...links.flatMap(l=>{const x=metric(i?w:'blood040',l,'connect_close');return [n(x.ops,1),n(x.p95,2)]})])),
  '## Stabilitate timp de 10 minute',
  'Zece procese, câte 600.000 de citiri, în total '+n(soak.reads)+' de citiri verificate. Serverul a înregistrat '+n(soak.executions)+' execuții pregătite, '+n(soak.commits)+' COMMIT și '+n(soak.rollbacks)+' ROLLBACK, fără autentificări sau conexiuni abandonate. În plus față de citiri au fost verificate '+n(soak.blobs)+' transferuri binare de 1 MiB. Serverul a avut un vârf de '+n(soak.serverPeak,2)+' MiB RAM.',
  mdTable(['Proces','Transport','RAM mediană','RAM de vârf','Privat minutul 2','Privat minutul 10','Δ privat'],links.flatMap(l=>people.map(c=>{const x=soak.clients[c+'-'+l];return [names[c],label(l),n(x.rss,2),n(x.peak,2),n(x.early,2),n(x.late,2),signed(x.change,2)]}))),
  'Toate valorile de memorie sunt în MiB. Coloanele de memorie privată folosesc mediana angajamentului privat din fiecare minut indicat. Testul s-a desfășurat la ritm fix. O observație de zece minute nu poate exclude o pierdere lentă de memorie.',
  '## Pool după câte un transfer de 1 MiB pe sesiune',
  mdTable(['Transport','Sesiuni','Buffere active','Buffere în repaus','RAM activă','RAM în repaus'],links.flatMap(l=>[1,8,16].map(k=>{const x=pool[l+'-'+k];return [label(l),k,n(x.heldBuffers,2),n(x.idleBuffers,2),n(x.held,2),n(x.idle,2)]}))),
  '## Memorie privată și resurse Windows',
  mdTable(resourceHeads,resourceRows),
  privateDescription,cpuDescription,
  '## Conectări repetate fără reluare',
  'Au reușit '+n(attemptSum)+' din 6.500 de conectări. Contorul de pe server exclude interogările de control. Timpii includ fiecare încercare, reușită sau eșuată.',
  mdTable(attemptHeaders,attemptRows()),
  '### '+previousTitle,previousDial,currentDial,previousBlob,
  '## Verificări și revenire după erori',
  mdTable(['MariaDB','Teste trecute','Dintre care pe server','Conectări separate'],tests.map(t=>[t.version,t.count,t.live,t.probes])),
  mdTable(['Scenariu','Recuperări','Mediană (ms)','p95 (ms)'],links.flatMap(l=>['stale_recovery','timeout_recovery'].map((k,i)=>{const a=recovery[l+'-'+k];return [(i?'Timp depășit':'Sesiune expirată')+' · '+label(l),a.n,n(a.median,2),n(a.p95,2)]}))),
  'Toate cele 77 de teste pe 12.1.2 au trecut și în modurile de protecție a memoriei guard și guard=underflow. La pierderea confirmării după COMMIT, observatorul a găsit o singură actualizare. În acest caz, verifică rezultatul pe o sesiune nouă înaintea oricărei reluări. Vezi [testele](blood/TESTING.md) și [metoda de măsurare](README.md). [Blood 0.0.28](https://github.com/anomalyco/blood/blob/v0.0.28/README.md) recomandă evitarea criptografiei și TLS în producție.']
writeFileSync(join(output,'REZULTATE.md'),md.join('\n\n')+'\n')
