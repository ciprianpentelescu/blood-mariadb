# MariaDB 0.4.0 în Blood · ghid de operare

**Folosește această versiune în dezvoltare și într-un mediu de test izolat.**
[Autorii Blood 0.0.28](https://github.com/anomalyco/blood/blob/v0.0.28/README.md)
avertizează că implementările pentru criptografie și TLS sunt neauditate
și recomandă evitarea lor în producție. Driverul depinde de aceste componente.
Testele locale nu înlătură această limitare.

Pentru instalare, autentificare și un prim SELECT vezi [GHID.md](GHID.md).
Pentru lista de probe și reproducerea lor vezi [TESTING.md](TESTING.md).

## 1. Configurarea unei instanțe de test

Pornește cu un utilizator separat, acces doar la schema de test și date
sintetice. Ține pool-ul deschis pe durata serviciului. Fiecare cerere
primește o singură sesiune prin `Checkout`. Exemplul de mai jos presupune
că ai configurat deja `std.sys.Host` și variabilele `user`, `password`
și `database`. Conexiunea este locală.

```blood
let cfg = mariadb.Config {
    user, password, database,
    connect_ms: 1600,
    timeout_ms: 3000,
    statement_ms: 1500,
    max_bytes: 8388608,
    max_rows: 10000,
    max_cells: 100000,
    retain_bytes: 262144,
}
let options = mariadb.PoolOptions {
    acquire_ms: 2500,
    max_waiters: 16,
    max_idle_ms: 60000,
    max_lifetime_ms: 900000,
}
provide { mariadb.Local } {
    let pool = mariadb.Pool.open_with(cfg, 4, options)?
    defer mariadb.Pool.close(move pool)
    provide { mariadb.Checkout(pool) } {
        let v = sql.scalar<i64>("SELECT 42", [])?
        assert v == 42
    }
    let status = pool.stats()
    let counters = pool.counters()
    assert status.waiting == 0
    assert counters.created == 1
    pool.drain()
}
```

Aceste valori sunt puncte de plecare. Ajustează-le pentru costul interogărilor,
limitele MariaDB și timpul de răspuns acceptat de aplicație. Patru procese
cu câte un pool de patru locuri pot consuma împreună 16 conexiuni. Lasă
loc pe server și pentru monitorizare și administrare.

Alege tipul de autentificare potrivit contului. Pentru TLS folosește
`mariadb.ExperimentalTls` împreună cu `.TlsPem(ca_pem)` sau `.SystemTls`.
Numele gazdei trebuie să corespundă certificatului. Testul pentru
`.SystemTls` a furnizat o autoritate locală doar procesului de test.
Validarea prin certificatele reale ale sistemului de operare și conexiunile
la distanță rămân de verificat în mediul aplicației.

## 2. Unde se aplică limitele de timp

| Opțiune | Când se aplică | Implicit |
| --- | --- | ---: |
| `PoolOptions.acquire_ms` | Așteptare în coadă, PING și eventuala deschidere a unei sesiuni noi, într-un singur buget | 0 |
| `Config.connect_ms` | Deschiderea conexiunii, inclusiv autentificarea și configurarea sesiunii | 5.000 ms |
| `Config.timeout_ms` | O comandă pe client, inclusiv citirea pachetelor răspunsului | 15.000 ms |
| `Config.statement_ms` | Limită cerută serverului pentru fiecare instrucțiune | 0 |

Cu `acquire_ms = 0`, o cerere primește imediat `Busy` când toate locurile
sunt ocupate. Operațiile de rețea își păstrează limitele proprii.
Cu o valoare pozitivă, cererile așteaptă în ordinea înscrierii. La
`max_waiters = 0` nu există așteptare la ocuparea locurilor.
Când o sesiune devine liberă, prima cerere are prioritate asupra ei chiar
dacă altă sarcină ajunge la pool înainte ca prima să se trezească.

Nu solicita a doua sesiune din interiorul unui bloc care ocupă singurul
loc. Refolosește sesiunea curentă și folosește `sql.savepoint` în
`sql.InTx` pentru anularea parțială.

O valoare pozitivă pentru `statement_ms` se aplică la conectare și după
resetare. O limită mai strictă existentă pe server este păstrată. Valoarea
zero lasă politica serverului neschimbată. Lasă timp între limita serverului
și limita clientului pentru transmiterea răspunsului.
[MariaDB verifică periodic timpul scurs](https://mariadb.com/docs/server/ha-and-performance/optimization-and-tuning/query-optimizations/aborting-statements),
deci oprirea poate întârzia. O rezolvare DNS blocantă sau o operație
criptografică deja începută pot depăși bugetul cerut pe client.

## 3. Ce faci când apare o eroare

Citește indicatorii chiar în blocul `Open` sau `Checkout` care a primit
eroarea, înainte de altă comandă. Înregistrează un identificator al cererii,
transportul, etapa, durata, tipul erorii, codul serverului și SQLSTATE.
Nu include parole, text SQL cu date sensibile sau parametri. `last_error()`
expune doar codul și SQLSTATE. O comandă nouă poate șterge diagnosticul.

| Situație | Acțiune |
| --- | --- |
| `Busy` înainte de a intra în `Checkout` | Limitează concurența sau răspunde că serviciul e ocupat. Driverul încă nu a executat cererea. |
| `Timeout` înainte de a primi sesiunea | Verifică gradul de ocupare, coada, PING și conectarea. Nu mări automat pool-ul. |
| `Timeout` cu cod MariaDB 1969 | Serverul a întrerupt comanda. Într-o tranzacție, propagă eroarea pentru anulare. Verifică `is_broken()`. |
| `Timeout` cu cod 1205 în tranzacție sau conflict 1213 | Driverul retrage sesiunea. Evaluează întreaga operație pe o sesiune nouă înainte să o reiei. |
| `rollback_only()` adevărat | O comandă incompatibilă a fost oprită. Ieși cu eroare din `sql.tx` sau execută `rollback(id)` dacă gestionezi manual tranzacția. |
| `execution_uncertain()` adevărat | Comanda de execuție a putut ajunge la server. Dacă putea schimba date, verifică efectul pe o sesiune nouă. |
| `commit_uncertain()` adevărat | Confirmarea tranzacției s-a pierdut. Caută cheia operației pe serverul principal înaintea oricărei reluări. |
| `is_broken()` adevărat | Părăsește sesiunea. La ieșire, pool-ul o elimină. O eroare de închidere după confirmarea unei scrieri păstrează rezultatul primit. |

Un răspuns complet de eroare poate însoți modificări parțiale. Un indicator
de incertitudine fals nu dovedește anularea tuturor efectelor. Driverul
nu execută automat din nou o instrucțiune a aplicației.

## 4. Evitarea modificărilor duplicate

[Exemplul executabil](request_tests.blood) folosește o cantitate și o
cheie unică de cerere. Ambele tabele sunt InnoDB. Exemplul acoperă
pierderea confirmării, primirea simultană a aceleiași cereri și folosirea
aceleiași chei cu altă cantitate.

1. Creează cheia la începutul operației și păstreaz-o la toate încercările.
   Într-o aplicație cu mai mulți clienți, include și identitatea autorizată
   a clientului în cheie și în verificările datelor.
2. În aceeași tranzacție, inserează cheia și parametrii operației într-un
   tabel cu o singură constrângere unică relevantă. Apoi modifică datele.
   Dacă operația eșuează, anulează și înregistrarea cheii.
3. Dacă inserarea cheii raportează duplicat, citește înregistrarea cu
   `SELECT ... FOR UPDATE` și verifică toate datele semnificative.
   Dacă diferă, refuză cererea. Dacă sunt aceleași, nu mai aplica efectul.
4. După o confirmare pierdută, folosește aceeași cheie într-o sesiune nouă.
   O citire fără rezultat de pe o replică întârziată nu dovedește că
   operația a eșuat. Păstrează înregistrarea cheii cât timp poate reveni cererea.

Dacă răspunsul conține un ID generat, păstrează-l împreună cu cheia pentru
a putea returna același rezultat. Efectele din afara bazei de date
necesită un mecanism separat. Acest exemplu nu garantează livrarea
unică a mesajelor către alte servicii.

## 5. Tranzacții și schimbări de schemă

MariaDB poate face [COMMIT înainte să execute unele comenzi](https://mariadb.com/docs/server/reference/sql-statements/transactions/sql-statements-that-cause-an-implicit-commit),
chiar dacă instrucțiunea eșuează. În 0.4.0, în interiorul unei tranzacții
gestionate sunt acceptate prefixele `SELECT`, `INSERT`, `UPDATE`, `DELETE`,
`REPLACE`, `WITH`, `SHOW`, `DESCRIBE`, `EXPLAIN`, `SAVEPOINT`,
`ROLLBACK TO` și `RELEASE SAVEPOINT`. Sunt acceptate comentarii obișnuite
de bloc la începutul comenzii. Comentariile de linie, cele executabile ori
imbricate și prefixele necunoscute sunt refuzate înainte de pregătire.

Execută schimbările de schemă într-un pas separat. Inclusiv tabelele
temporare se creează înaintea tranzacției. Verificarea primului cuvânt
este o protecție pentru greșeli de utilizare. Aplicația trebuie să
controleze textul SQL și să transmită parametrii separat. Folosește ID-ul
unei tranzacții numai pe conexiunea curentă și cât timp tranzacția e activă.
Nu îl păstra ca ID al unei cereri între sesiuni.

## 6. Monitorizare și oprire controlată

- Urmărește `pool.stats()` pentru `open`, `idle`, `waiting`, `busy`,
  `timeouts`, `discarded` și `draining`. Numărul de locuri deschise
  include rezervările în curs de conectare. `timeouts` se referă la
  obținerea sesiunilor. Măsoară separat timpii comenzilor SQL.
- Urmărește `pool.counters()` pentru sesiuni livrate noi sau refolosite,
  vârful de ocupare și de așteptare, intrările în coadă, eșecurile și
  închiderile planificate. Compară diferențele dintre două eșantioane.
- Măsoară RAM a procesului și memoria privată angajată separat. Nu le
  aduna. `idle_buffer_bytes()` acoperă doar bufferele de recepție SQL
  din sesiunile disponibile. Limita pe rezultat nu este o limită a
  întregului proces.
- `max_idle_ms` și `max_lifetime_ms` sunt dezactivate implicit. Driverul
  verifică vârsta la preluare și durata de viață și la returnare.
  `pool.prune()` închide acum sesiunile libere expirate. Driverul nu
  pornește un fir separat de curățare.
- La oprire, încetează să accepți cereri, apelează `pool.drain()`,
  lasă lucrătorii activi să termine, apoi eliberează pool-ul prin
  `Pool.close(move pool)`. `drain()` este definitiv și nu întrerupe
  tranzacția unei cereri care a primit deja conexiunea.

## 7. Ce rămâne de verificat înainte de producție

Verifică pe infrastructura țintă aplicația reală, certificatele, rolurile
MariaDB, timpii de rețea, limitele serverului și comportamentul la comutarea
între noduri. Pregătește revenirea la clientul folosit în prezent. O
repornire controlată a serverului și zece minute de sarcină locală nu
acoperă pierderea bruscă a alimentării, replicarea, avarierea discului,
pierderile lente de memorie sau un audit de securitate.
