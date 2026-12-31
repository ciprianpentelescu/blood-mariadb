# Blood 0.4.0 pentru MariaDB · validare locală

[Raport interactiv](raport.html) · [PDF](raport.pdf) · [Rezultate pe scenarii](REZULTATE.md) · [Ghidul în română](blood/GHID.md) · [Operare și incidente](blood/OPERARE.md)

Biblioteca din `blood/` este scrisă integral în Blood. Folosește direct protocolul MariaDB și pachetele Blood `sql`, `tls` și `tls.io`. Programele Node.js și Rust sunt clienți independenți de comparație. PowerShell pornește serverele și măsoară procesele în Windows. Driverul nu apelează aceste instrumente.

**Folosire experimentală.** Autorii [Blood 0.0.28](https://github.com/anomalyco/blood/blob/v0.0.28/README.md) avertizează că biblioteca criptografică și TLS nu au fost auditate și recomandă evitarea lor în producție. Probele locale nu validează configurația unui server public, alte sisteme de operare, recuperarea după avarierea unui disc sau replicarea.

## Conținutul pachetului

- `blood/` conține driverul 0.4.0, exemplul, testele și clienții de măsurare.
- `baseline/` reproduce sursele 0.3.0 pentru aceeași comparație BLOB. `before.blood` se adaugă doar unei copii temporare a acestei versiuni și verifică trei comportamente dinaintea corecțiilor.
- `node/` și `rust/` conțin implementările de referință cu dependențe fixate.
- `windows/` conține infrastructura locală de test. Sesiunile de test nu au nevoie de acces la datele unei aplicații.
- `results/` cuprinde măsurătorile brute, ordinea de rulare, contoarele serverelor, tabelele CSV și rezumatul JSON. Arhiva omite parolele, bazele de date, certificatele, cheile, executabilele și modulele instalate.
- `analyze.mjs` verifică probele și calculează statisticile. `report.mjs` și `report.css` generează raportul HTML autonom și tabelele Markdown. `results.test.mjs` verifică independent rezultatele. `SHA256SUMS` conține amprentele fișierelor livrate.

## Recalculare fără server

Din directorul acestui fișier, cu Node.js 26 instalat, rulează comenzile de mai jos. Analiza și raportul utilizează numai modulele standard Node.js.

```powershell
node analyze.mjs
node --test results.test.mjs
node report.mjs
```

Pentru o singură secțiune folosește, de exemplu, `node analyze.mjs results blobs`. Secțiunile sunt `tests`, `blobs`, `speed`, `soak`, `pool`, `recovery`, `attempts`, `pressure` și `restart`. Raportul HTML se deschide și fără internet. La imprimare include ambele transporturi. PDF-ul a fost exportat din raportul HTML pe A4, cu fundalurile active. Pentru verificarea arhivei înainte de compilare rulează din directorul extras următoarele comenzi.

```powershell
foreach ($line in Get-Content -LiteralPath .\SHA256SUMS) {
    $expected, $file = $line -split '  ', 2
    if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) {
        throw "Fișier diferit: $file"
    }
}
```

## Reproducerea testelor

Ai nevoie de Windows x64, PowerShell, Blood 0.0.28 cu Git și linker funcțional, Node.js cu npm, Rust cu Cargo și arhivele Windows MariaDB 10.11.14, 11.4.5 și 12.1.2 dezarhivate. Serverele folosite în test includ `auth_ed25519.dll`. Versiunea 12.1.2 a avut [PARSEC](https://mariadb.com/docs/server/reference/plugins/authentication-plugins/authentication-plugin-parsec) activ. Fiecare server trebuie să poată asculta pe 127.0.0.1 și ::1. Alege un port liber.

```powershell
Push-Location .\blood
blood pkg fetch
blood check --frozen
blood lint
blood test --engine vm --skip-tag live
blood test --engine vm -k "wire length and packet sequence property" --seeds 0:1024
blood build example.main --release -o maria-probe.exe
blood build loadtest.main --release -o maria-load.exe
blood build poolsize.main --release -o poolsize.exe
Pop-Location

Push-Location .\baseline
blood pkg fetch
blood build loadtest.main --release -o maria-load.exe
Pop-Location

Push-Location .\node
npm.cmd ci --ignore-scripts --no-audit --no-fund
Pop-Location
Push-Location .\rust
cargo build --locked --release --bins
Pop-Location

$probe = Join-Path $env:TEMP ('blood-attempts-' + [guid]::NewGuid().ToString('N'))
& .\windows\build-attempts.ps1 -WorkDir $probe
$work = Join-Path $env:TEMP ('blood-maria-' + [guid]::NewGuid().ToString('N'))
$paths = @{
    WorkDir = $work
    Maria10 = 'C:\tools\mariadb-10.11.14-winx64'
    Maria11 = 'C:\tools\mariadb-11.4.5-winx64'
    Maria12 = 'C:\tools\mariadb-12.1.2-winx64'
}
& .\windows\verify.ps1 @paths
```

Dacă ai setat alt director Cargo, adaugă `RustExe` în tabelul de argumente. Pe mașina de test am folosit Rust GNU cu `RUSTFLAGS=-C link-self-contained=yes`. Blood a folosit LLVM-MinGW și un adaptor de linker Windows exterior pachetului. Configurează uneltele pentru propriul sistem. Scripturile nu instalează nimic ca serviciu și nu modifică depozitul de certificate de încredere.

`verify.ps1` lansează pe rând fiecare probă și scrie rezultatele separat de cele livrate. Pentru un singur grup de teste rulează `windows/server.ps1` cu un director nou. Exemplul următor rulează inclusiv testele de avarie. Folosește doar instanța locală de unică folosință creată de script. Pentru repetarea întregii serii, rezervă și timp pentru compilare, testele funcționale, măsurătorile de transfer și celelalte probe. Testul continuu durează exact 600 de cicluri de o secundă per proces.

```powershell
$work = Join-Path $env:TEMP ('blood-test-' + [guid]::NewGuid().ToString('N'))
& .\windows\server.ps1 -MariaDBRoot 'C:\tools\mariadb-12.1.2-winx64' -WorkDir $work -Mode Test
```

**Protejează directorul de lucru.** Fiecare instanță utilizează autentificare și certificate de test generate local. Datele serverului și cheia privată rămân în directorul temporar după oprire. Nu îl distribui. Pentru export folosește numai `windows/export.ps1` și verifică fișierele rezultate. Poți elimina directorul temporar propriu după ce serverele s-au oprit și ai păstrat rezultatele dorite.

## Verificări de fiabilitate

### Exemplele din documentație

[Scriptul pentru exemple](windows/guides.ps1) extrage toate cele zece blocuri Blood din [README](blood/README.md), [ghidul în română](blood/GHID.md) și [ghidul de operare](blood/OPERARE.md). Un bloc definește o structură. Celelalte nouă rulează ca teste în pachetul consumator `example`. Scriptul completează datele de conectare, portul local, numele gazdei pentru certificatul de test, tabelele temporare, datele de probă și verificările rezultatelor. Folosește o copie de lucru și o instanță separată de MariaDB 12.1.2.

[Rezultatul](results/guides/tests.txt) include nouă probe reușite, separat de cele 77 de teste ale pachetului. [Contoarele MariaDB](results/guides/server.csv) confirmă 13 execuții pregătite, o conexiune prin TLS, două trimiteri binare separate și un COMMIT. Pentru a repeta doar această parte, rulează comenzile următoare.

```powershell
$examples = Join-Path $env:TEMP ('blood-examples-' + [guid]::NewGuid().ToString('N'))
& .\windows\guides.ps1 -WorkDir $examples -MariaDBRoot 'C:\tools\mariadb-12.1.2-winx64'
```

### Tranzacții înainte și după corecții

[Proba cu 0.3.0](before.blood) este separată de testele driverului curent. Cele trei teste trec atunci când reproduc fiecare problemă pe serverul temporar 12.1.2. Arhiva păstrează [rezultatul](results/before12/tests.txt) și [contoarele](results/before12/server.csv). Exemplul cu DDL arată că o comandă CREATE TABLE eșuată poate confirma o scriere anterioară. Celelalte două probe verifică efectul modului CHAIN și coliziunea identificatorilor între două sesiuni.

[În 0.4.0](blood/transaction_tests.blood), driverul verifică prefixul instrucțiunii înainte să o trimită dintr-o tranzacție gestionată. Verificarea de pe altă conexiune arată că actualizarea nu a fost salvată după ROLLBACK. Alte teste acoperă COMMIT pierdut, autocommit fără răspuns, eroare la eliberarea unei instrucțiuni deja confirmate, blocare InnoDB și [cereri repetate cu aceeași cheie](blood/request_tests.blood). Valoarea unui contor de teste fără erori nu demonstrează siguranța tuturor comenzilor SQL sau izolarea între utilizatori în orice configurație.

Pe MariaDB 12.1.2 am rulat toate cele 77 de teste atât cu `blood test --guard`, cât și cu `blood test --guard=underflow`. Vezi [prima rulare](results/guard12/tests.txt), [a doua rulare](results/underflow12/tests.txt) și [verificările offline](results/offline.txt). Offline sunt 22 de teste, inclusiv două pentru calcularea percentilelor. Testul generativ separat verifică 1.024 de cazuri. Testele live sunt activate explicit în script. Pe versiunile fără PARSEC se omite numai testul dedicat acelui modul.

### Opt lucrători pe două sesiuni

`-Mode Pressure` pornește câte un proces pentru TCP și TLS. În fiecare dintre cele trei runde, opt lucrători solicită câte 500 de sesiuni, folosind același pool de două locuri. Termenul de preluare este de cinci secunde. Cel mult șase cereri pot aștepta un loc. O sesiune deja rezervată primului solicitant la trezire se numără o singură dată. Cererile noi nu pot trece în fața lui.

Fiecare preluare verifică dacă variabila sesiunii e inițial goală, scrie o valoare specifică lucrătorului și o recitește. Rezultă 72.000 de execuții pregătite plus două verificări de transport. Analiza verifică aceste contoare, identitatea transporturilor, vârful de ocupare, numărul de sesiuni create, reutilizate și închise, depășirile de timp și erorile. Cronometrul de preluare pornește înainte de intrarea în `Checkout` și se oprește la primirea sesiunii. Durata rundei include și comenzile, resetarea și planificarea lucrătorilor. Fiecare percentilă raportată este mediana celor trei percentile de rundă.

### Repornirea serverului de test

`-Mode Restart` pornește un client TCP și unul TLS. Fiecare client folosește un tabel InnoDB propriu și un pool cu două locuri. Pentru fiecare rundă, o sesiune crește valoarea cu 1.000 într-o tranzacție deschisă. Cealaltă verifică valoarea confirmată și revine în pool. Scriptul verifică proprietarul procesului care ascultă pe portul de test și starea datelor printr-o a treia conexiune. Apoi oprește controlat instanța MariaDB temporară. Niciun client nu se oprește.

Cu serverul oprit, fiecare client verifică detectarea conexiunii pierdute și o încercare nouă care trebuie să eșueze. Scriptul repornește MariaDB în același director și verifică datele înainte să deblocheze clienții. Fiecare client recitește valoarea veche, confirmă o singură creștere cu 1 și verifică rezultatul. După trei runde, fiecare tabel trebuie să aibă valoarea 3. Vezi [observațiile independente](results/restart/restart-server.csv), [valoarea finală](results/restart/restart-final.csv) și [programul Blood](blood/loadtest/operations.blood).

`ready_to_result_ns` începe la observarea semnalului de disponibilitate și include preluarea noii sesiuni, citirea de control și returnarea în pool. `startup_ms` măsoară pornirea până după verificarea datelor de către coordonator. `down_ns` măsoară eșecul intenționat al preluării cât timp serverul este oprit. Cele trei intervale se raportează separat. Proba nu simulează oprirea bruscă a sistemului, deteriorarea datelor sau schimbarea nodului principal.

## Cum să citești valorile

### Transferul de 1 MiB

Probele principale folosesc metoda nativă și aceeași interogare pregătită, `SELECT CAST(? AS BINARY)`. Pentru fiecare client, fiecare transport și fiecare rundă pornește un proces nou. Conectarea și 10 execuții de încălzire preced cele 100 de transferuri cronometrate. Se verifică integral fiecare răspuns. O operație include expedierea și primirea a câte 1 MiB. Numărul de operații pe secundă nu reprezintă lățimea brută a rețelei.

Fiecare client și fiecare variantă ocupă pe rând toate cele opt poziții în ordinea testului. Contoarele `Com_stmt_execute` trebuie să crească cu 111 per proces, incluzând interogarea pentru verificarea transportului. Contorul `Com_stmt_send_long_data` confirmă folosirea [comenzii pentru date binare mari](https://mariadb.com/docs/server/reference/clientserver-protocol/3-binary-protocol-prepared-statements/com_stmt_send_long_data). Varianta `inline` din 0.4.0 izolează efectul dezactivării acestei comenzi. Celelalte trei variante pregătesc explicit interogarea și verifică separat conținutul variabil, extragerea prin `scalar_blob` și reutilizarea unui argument constant.

Viteza unei runde este numărul de operații împărțit la durata totală a buclei cronometrate. p95 se calculează pe mostrele fiecărei runde, prin rangul cel mai apropiat în sus. Raportul folosește mediana vitezelor și, separat, mediana p95. Procentele compară medianele. Intervalul afișat este minim–maxim. Toate rundele intră în calcul. Variațiile de planificare, alocare și transport local se văd mai ales în p95.

### Interogări și conectări

Rezultatele pentru operațiile de zi cu zi folosesc trei runde rulate pe rând, cu ordinea clienților rotită. Baza de date este pe aceeași mașină. Testele pentru inițializare deschid și închid câte 100 de sesiuni reale, fără a folosi un pool. Pentru metodele moderne, Blood repetă doar proba de conectare cu un cont dedicat. Pentru probele de interogare, fiecare client folosește contul nativ. Testele cu 1, 2, 4 sau 8 lucrători includ 10.000 de citiri per lucrător, iar viteza agregată include costul pool-ului. Vârfurile de memorie din `summary-speed.csv` privesc întregul proces și se repetă pentru toate cazurile procesului. Pentru a compara memoria unui singur transfer folosește `summary-blobs.csv`. Datele brute `speed/*-*.csv` conțin și transferul de 1 MiB, care se execută după alte scenarii în același proces. Comparația principală folosește exclusiv procesele izolate din `blobs/`.

### Înregistrarea întreruperilor

În măsurătorile de viteză, clienții rulează pe rând. O eventuală întrerupere într-o rundă repetată rămâne consemnată în `results/speed/interruptions.csv`. Un fișier cu doar antet indică absența reluărilor. Rezultatele acestei ediții nu combină runde din măsurătorile edițiilor anterioare.

Mediana de viteză folosește cele trei runde complete pentru fiecare client. Numai pentru `-Mode Speed`, opțiunea `-RetryTimeouts 2` permite repetarea integrală a unui proces de măsurare de cel mult două ori după un mesaj explicit de expirare. Opțiunea implicită este zero. Dacă această opțiune este folosită, [jurnalul seriei](results/speed/interruptions.csv) și fișierele `interrupted-*.csv` păstrează eventualele întreruperi. Driverul nu reia nicio comandă SQL eșuată. În testul de viteză nu sunt activate scrierile în tabele persistente.

### De ce apăreau 91 de conectări pe secundă

[Rezumatul 0.2.0](history/v020.csv) și [cronometrarea pe etape](history/stages.csv) provin din seria veche. În `v020.csv`, folosește rândurile cu `transport=tcp` și `case=connect_close` ori `case=blob_1m`. În `stages.csv`, folosește `tag=phasetime`, `link=tcp` și `method=default`. Prima probă raportează viteza calculată pe șase runde. A doua cronometrează separat etapele pentru încă 100 de conectări. Datele istorice rămân separate de calculele pentru 0.4.0.

[Codul de conectare](blood/socket.blood) folosește pe Windows mesajul inițial de la server și limitează așteptarea lui la 5 ms când conectarea e în curs. Pentru BLOB, [trimiterea datelor separat](blood/long.blood) evită construirea unui pachet de execuție care să conțină întregul bloc. Diferența se poate măsura direct în seria 0.4.0 comparând `blood040` și `inline` pe același transport.

### Conectări fizice individuale

`-Mode Attempts` înregistrează fiecare conectare, inclusiv încercările expirate sau respinse. Nu repetă o încercare eșuată. Sunt cinci configurații, cu 1.000 de încercări TCP și 300 TLS fiecare, pe același server. Fiecare client verifică separat transportul, apoi deschide și închide sesiuni individuale fără pool. Duratele includ și eșecurile. `Connections` de pe server include sesiunea de control și monitorizarea, care sunt scăzute pentru tabel. ID-urile conexiunilor sunt verificate pentru unicitate. Clienții de referință folosesc conturi native. Pentru Blood, `windows/build-attempts.ps1` copiază sursele într-un spațiu de lucru nou și folosește numai acolo `attempts/main.blood` ca punct de intrare.

### RAM și stabilitate

`windows/memory.ps1` interoghează [contoarele Windows ale procesului](https://learn.microsoft.com/en-us/windows/win32/api/psapi/ns-psapi-process_memory_counters_ex2). RAM este memoria rezidentă, inclusiv paginile partajate. Vârful procesului provine de la sistemul de operare. Memoria privată angajată poate include pagini nerezidente. Cele două valori nu se adună. Unitatea folosită este MiB, adică 1.048.576 octeți. Proba de pool folosește câte un proces nou pentru 1, 8 și 16 sesiuni, cu o fereastră mediană de la 0,5 la 2 secunde după marcajul fiecărei faze. Contoarele de capacitate Blood exclud mesajele SQL decodate și TLS.

În `usage.csv`, `working_bytes` este memoria rezidentă totală, `private_working_bytes` este componenta rezidentă privată și `private_bytes` este memoria privată angajată. Valorile sunt în octeți. `peak_working_bytes` și `peak_private_bytes` vin de la Windows. [Timpul de procesor](https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.process.totalprocessortime) se cumulează pentru firele procesului. [Numărul de handle-uri](https://learn.microsoft.com/en-us/dotnet/api/system.diagnostics.process.handlecount) include și alte resurse Windows în afara conexiunilor. Comparația se face între medianele minutelor 2 și 10.

Testul de stabilitate durează 600 de secunde și rulează simultan cele zece procese. Nu este o probă de debit maxim. Fiecare proces menține o sesiune care verifică tranzacții și un pool cu patru sesiuni. Fiecare lucrător verifică un lot de 250 de citiri pe secundă. În fiecare secundă, sesiunea separată actualizează o valoare, alternează între COMMIT și ROLLBACK și citește rezultatul. Din zece în zece secunde, verifică și o eroare de cheie duplicată plus un bloc de 1 MiB cu trei zone modificate. Toate procesele livrează atât numărătoarea, cât și verificările de integritate. Se eșantionează RAM la aproximativ o secundă și contoarele MariaDB la 30 de secunde.

Numărul de execuții pregătite per proces este 600.000 de citiri, 403 operații de inițializare și încălzire, 2.400 de verificări periodice și 180 de operații suplimentare. Cele 6.029.830 de execuții se verifică separat cu MariaDB. Comenzile de monitorizare folosesc propriile conexiuni. Datele din minutul 2 și minutul 10 sunt mediane pentru memoria privată angajată. Activitatea altor procese și reutilizarea paginilor de către sistem pot produce fluctuații.

Testul de recuperare rulează separat cu `wait_timeout=2`. Se așteaptă închiderea sesiunii inactive sau se impune o limită de 80 ms la o comandă care ar dura 250 ms. Se măsoară apoi obținerea unei conexiuni funcționale, verificarea valorii 42 și returnarea în pool. Deconectările forțate sunt intenționate. Vezi [testele de întrerupere a tranzacțiilor](blood/fault_tests.blood) pentru cazul în care clientul a pierdut confirmarea unei scrieri.
