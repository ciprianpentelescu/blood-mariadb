# MariaDB 0.4.0 pentru Blood 0.0.28

Driverul este scris integral în Blood. Comunică direct cu serverul prin TCP.
În aplicație folosești `sql.exec`, `sql.query_as`, `sql.scalar` și `sql.tx`.
**Folosește această versiune pentru dezvoltare și testare.** Proiectul [Blood 0.0.28](https://github.com/anomalyco/blood/blob/v0.0.28/README.md) avertizează că biblioteca criptografică și TLS nu au fost auditate și recomandă să le eviți în producție.

## Ce se schimbă în 0.4.0

- Comenzile DDL și controlul manual al tranzacțiilor sunt refuzate în
  tranzacțiile gestionate. Mută schimbările de schemă într-un pas separat.
- `Pool.open` își păstrează comportamentul la ocuparea tuturor locurilor.
  `Pool.open_with` adaugă o coadă cu timp limitat, expirarea sesiunilor și
  oprirea controlată prin `drain()`.
- `Config.statement_ms` cere opțional o limită de execuție direct pe server.
  Valoarea implicită zero păstrează setarea MariaDB.
- Verifică separat `execution_uncertain()` la o scriere și
  `commit_uncertain()` la confirmarea unei tranzacții.

Vezi [ghidul de operare](OPERARE.md) pentru un exemplu de configurare, tratarea
erorilor, evitarea scrierilor duplicate și verificarea indicatorilor din pool.

## Verificare rapidă în Windows

Exemplul compilat se numește `maria-probe.exe`. Acesta verifică conexiunea
prin PING și execută un SELECT cu parametrul 42. Nu creează tabele și nu
schimbă datele aplicației.

Deschide PowerShell în directorul executabilului. Înlocuiește numele bazei
de date și introdu datele contului MariaDB în fereastra de autentificare.

```powershell
$env:MARIADB_HOST = '127.0.0.1'
$env:MARIADB_PORT = '3306'
$env:MARIADB_DATABASE = 'baza_mea'
$env:MARIADB_AUTH = 'native'
$account = Get-Credential -Message 'Contul MariaDB pentru test'
$env:MARIADB_USER = $account.UserName
$env:MARIADB_PASSWORD = $account.GetNetworkCredential().Password
try {
    .\maria-probe.exe
} finally {
    $env:MARIADB_PASSWORD = $null
    $account = $null
}
```

Dacă legătura funcționează, programul afișează versiunea MariaDB, baza de
date, identificatorul conexiunii și valoarea 42. Parola ajunge în mediul
procesului pe durata testului. Nu o salva în cod sau în Git.

Pentru un server la distanță, setează `MARIADB_HOST` la numele din certificatul
serverului. Exemplul cere TLS 1.3 și verifică certificatul. Dacă ai propria
autoritate de certificare, setează `MARIADB_CA_FILE` la calea fișierului PEM
înainte de rulare. În biblioteca Blood, parametrul `.TlsPem` primește conținutul
fișierului. Conexiunile necriptate sunt limitate la 127.0.0.1, localhost și ::1.

## Alegerea autentificării

Alege metoda contului MariaDB în `Config.auth`. Exemplul și programele de test
citesc și variabila de mediu `MARIADB_AUTH`. Driverul nu încearcă automat o altă
metodă la eșec. Folosește un cont de test separat pentru fiecare metodă.

| Variabilă | Configurație | Condiții |
| --- | --- | --- |
| `native` | `.Native` | Valoarea implicită, pentru conturi `mysql_native_password` |
| `ed25519` | `.Ed25519` | Modulul [ed25519](https://mariadb.com/docs/server/reference/plugins/authentication-plugins/authentication-plugin-ed25519) activ și parolă de exact 32 de octeți în UTF-8 |
| `parsec` | `.Parsec` | [PARSEC](https://mariadb.com/docs/server/reference/plugins/authentication-plugins/authentication-plugin-parsec) activ, disponibil în MariaDB de la 11.6, parolă nevidă |

Condiția de 32 de octeți vine din API-ul de semnare oferit de această versiune de
Blood. Numărul de caractere poate fi diferit pentru diacritice. Driverul
refuză alte lungimi, fără ajustarea parolei. Pe serverul 12.1.2 am verificat
PARSEC și cu o parolă de 37 de octeți. Pentru PARSEC, clientul acceptă factorii
de iterație 0–8 și refuză un factor mai mare înainte de derivarea cheii.

## Compilare din surse

Ai nevoie de Blood 0.0.28, Git și un mediu de compilare nativă compatibil.
Din directorul proiectului, cu uneltele disponibile în PATH, rulează comenzile următoare.

```powershell
blood pkg fetch
blood check
blood lint
blood test --engine vm --skip-tag live
blood build example.main --release -o maria-probe.exe
```

## Utilizare în aplicație

[Exemplul complet](example/main.blood) citește configurarea din mediu.
Într-o aplicație cu `std.sys.Host` activ și variabilele de conectare pregătite,
poți citi un rând astfel.

```blood
@derive(sql.Row)
struct Client { id: i64, nume: str }
```

```blood
let cfg = mariadb.Config { user, password, database }
provide { mariadb.Local, mariadb.Open(cfg) } {
    let client = sql.query_one<Client>(
        "SELECT id, nume FROM clienti WHERE id = ?",
        [sql.int(42)],
    )?
}
```

Conexiunea rămâne deschisă până la ieșirea din blocul `provide`. Pentru mai
multe cereri simultane, folosește `mariadb.Pool.open` și câte un
`mariadb.Checkout` pentru fiecare cerere. Parametrii SQL se trimit separat
de textul comenzii.

[Documentația tehnică](README.md) descrie tranzacțiile, limitele și tipurile de date.
[Instrucțiunile de verificare](TESTING.md) explică testele pe un server temporar.
Biblioteca TLS din Blood este încă în stadiu pre-alpha și nu a fost auditată.
Nu folosi această versiune în producție.

## Ce faci după întreruperea unei tranzacții

Citește `mariadb.Session.commit_uncertain()` în interiorul blocului
`Open` sau `Checkout`, imediat după eroare. La o conexiune deținută direct,
folosește `conn.commit_uncertain()`. Dacă valoarea este adevărată, serverul
poate să fi aplicat deja schimbarea. Închide sesiunea, caută operațiunea pe
o conexiune nouă după o cheie unică aleasă înaintea tranzacției și repetă
doar dacă starea aplicației permite acest lucru. Driverul nu repetă scrierile.

Indicatorul se referă doar la o încercare explicită de `COMMIT`. O valoare
falsă nu garantează că o scriere în autocommit sau o comandă DDL a fost
anulată. `Session.is_broken()` indică o sesiune care trebuie abandonată.
Pool-ul o elimină la ieșirea din bloc. La o comandă fără răspuns final,
`execution_uncertain()` indică posibilitatea ca execuția să fi ajuns la
server. Un răspuns de eroare primit integral poate totuși să ascundă
efecte parțiale. Verifică rezultatul unei scrieri înainte să o repeți.

## BLOB-uri și RAM

Pentru fișiere diferite, pregătește interogarea o singură dată în sesiune.
Dacă ai deja un `std.bytes.Bytes` numit `date` pe care îl poți ceda, poți evita
copierea la conversia parametrului și la extragerea rezultatului.

```blood
let stmt = sql"SELECT CAST(? AS BINARY)".prepare()?
let params = [mariadb.owned_blob(move date)]
let rezultat = mariadb.scalar_blob(stmt, params)?
```

Dacă aplicația mai folosește datele inițiale, transmite `sql.bytes(date)`.
`scalar_blob` cere un rând și o singură coloană binară nenulă. Valorile cu
cel puțin 256 KiB sunt expediate în bucăți de cel mult 1 MiB. Pentru
compatibilitate poți seta `long_data_threshold = 0`. Datele de intrare și
rezultatul trebuie să încapă în memorie, inclusiv la transmiterea în bucăți.

| Câmp din `Config` | Implicit | Ce limitează |
| --- | ---: | --- |
| `max_bytes` | 32 MiB | Dimensiunea logică a cererii și, separat, a răspunsului, inclusiv metadatele protocolului |
| `max_rows` | 100 000 | Numărul de rânduri dintr-un rezultat |
| `max_cells` | 1 048 576 | Numărul de valori, inclusiv pozițiile NULL |
| `retain_bytes` | 2 MiB | Capacitatea bufferului de recepție după o comandă încheiată. Zero solicită eliberarea lui |

La returnarea în pool limita scade la cel mult 64 KiB pe conexiune.
`Session.buffer_capacity()` raportează capacitatea curentă, iar
`pool.idle_buffer_bytes()` însumează capacitățile sesiunilor disponibile.
Pentru RAM totală măsoară procesul. Aceste contoare exclud rezultatele,
stivele, memoria TLS, alocatorul și memoria serverului.

## Viteză, memorie și stabilitate

Programul [loadtest](loadtest/README.md) este scris în Blood. Folosește o bază
locală separată, numită `blood_test`. Comanda `blood build loadtest.main --release -o maria-load.exe`
produce executabilul care verifică rezultatele și scrie măsurătorile în CSV.
Modurile `speed`, `memory`, `soak` și `recovery` acoperă viteza, memoria pe
scenarii, stabilitatea în timp și refacerea conexiunilor. Măsoară memoria
procesului din sistemul de operare. Pentru scrieri în tabelul de test obișnuit
activează `BLOOD_BENCH_WRITES=1` numai într-o bază de unică folosință.
Testul `soak` durează implicit 10 minute. Cu `BLOOD_BENCH_VARIANT=blobs`
verifică și un bloc diferit de 1 MiB la fiecare 10 secunde. Modul `pressure`
testează opt lucrători pe două sesiuni. Modul `restart` necesită serverul
temporar și coordonarea din arhiva separată de validare.

## Ce s-a schimbat în 0.2.1

La o conectare în curs pe Windows, driverul urmărește mai întâi sosirea
mesajului inițial al serverului, cel mult 5 ms. Dacă mesajul vine mai repede,
trece imediat la verificarea socketului. Dacă întârzie, driverul verifică
și atunci starea socketului, apoi continuă să aștepte mesajul în limita
`connect_ms`. Verificarea certificatului, autentificarea și alegerea
setului de caractere rămân active. Într-o aplicație cu cereri repetate
poți scuti întreaga inițializare folosind o sesiune persistentă sau un pool.

[Programul poolsize](poolsize/README.md) ajută la măsurarea memoriei cu
0 până la 64 de sesiuni deschise, înainte și după returnarea lor în pool.
