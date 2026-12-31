# Blood 0.4.0 pentru MariaDB

[Raport interactiv](raport.html) · [PDF](raport.pdf) · [Ghidul driverului](blood/GHID.md)

Date locale pe Windows x64, cu MariaDB 12.1.2. Testele funcționale acoperă încă două versiuni de server. Driverul rămâne experimental.

## Opt lucrători pe două conexiuni

Opt lucrători au împărțit două conexiuni. Fiecare a verificat că sesiunea primită era curată, a scris o variabilă proprie și a recitit-o. În cele trei runde pe fiecare transport, cel mult 6 cereri au așteptat simultan un loc.

| Transport | Preluări | În coadă | Reutilizări | p95 (ms) | p99 (ms) | Erori |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| TCP local | 12.000 | 11.989 | 11.994 | 2,41 | 2,62 | 0 |
| TLS 1.3 | 12.000 | 11.983 | 11.994 | 2,86 | 3,31 | 0 |

Timpul măsurat până la obținerea unei conexiuni include așteptarea, verificarea conexiunii sau deschiderea ei. Pentru p95 și p99 am folosit mediana percentilelor din trei runde. Fiecare rundă include 4.000 de preluări.

## Reporniri controlate

Am repornit de trei ori instanța MariaDB prin oprire controlată, cu doi clienți rămași în funcțiune. Fiecare avea o tranzacție deschisă și o sesiune în repaus. O conexiune de control a verificat valorile din InnoDB înainte și după fiecare repornire.

| Transport | Anulări | Confirmări | Sesiuni eliminate | Mediană (ms) | Max. (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| TCP local | 3 | 3 | 6 | 2,17 | 2,31 |
| TLS 1.3 | 3 | 3 | 6 | 4,79 | 5,18 |

Timpul include obținerea unei conexiuni noi, citirea de control și returnarea în pool după semnalul de disponibilitate. Oprirea și pornirea sunt separate. Medianele au fost 336 ms la oprire și 1.611 ms la pornire, inclusiv verificările locale.

În timpul opririlor am încercat intenționat 6 conectări. Toate au raportat indisponibilitatea, în mediană după 2.008,7 ms prin TCP și 2.008,2 ms prin TLS. Testul acoperă reporniri controlate. Avariile de disc, întreruperile de curent și comutarea la o replică rămân neverificate.

## Tranzacții și confirmări pierdute

| Caz | 0.3.0 | 0.4.0 |
| --- | --- | --- |
| Comandă DDL într-o tranzacție | Pe 0.3.0, crearea unui tabel deja existent a eșuat, însă actualizarea anterioară a rămas salvată după ROLLBACK. | Pe 0.4.0, driverul refuză comanda înainte de trimitere. Doar ROLLBACK poate încheia tranzacția. |
| Identificator de pe altă sesiune | În 0.3.0, două sesiuni puteau avea tranzacții cu același număr. | În proba cu 0.4.0, citirea, COMMIT și ROLLBACK cu identificatorul altei sesiuni au fost refuzate. |
| Server configurat cu CHAIN | Cu 0.3.0, COMMIT pornea automat altă tranzacție și conexiunea era marcată ca nesigură. | 0.4.0 încheie explicit tranzacția. Au fost verificate atât CHAIN, cât și RELEASE, la COMMIT și ROLLBACK. |

Am eliminat răspunsul real la COMMIT după ce serverul a aplicat actualizarea. O cheie unică, înregistrată în aceeași tranzacție cu modificarea, a permis recunoașterea cererii pe o sesiune nouă. Două cereri simultane cu aceeași cheie au aplicat operația o singură dată. O cheie refolosită cu alte date a fost refuzată.

Aplicația trebuie să păstreze cheia și datele cererii și să le verifice pe serverul principal. Driverul nu repetă automat comenzile. O pierdere a confirmării în modul autocommit poate fi detectată separat prin execution_uncertain().

| Caz | Efect măsurat |
| --- | --- |
| Limită pe server | Cu o limită de 120 ms, MariaDB a oprit interogarea lentă și a trimis codul 1969. Am putut anula tranzacția pe aceeași sesiune. O limită existentă de 75 ms a fost păstrată. |
| Timp depășit pe client | Când răspunsul nu a sosit la timp, clientul a renunțat la conexiune. La următoarea cerere, pool-ul a livrat o sesiune nouă. |
| Blocare InnoDB | Două tranzacții au cerut același rând. La codul 1205, driverul a retras sesiunea afectată. Scrierea anterioară din acea tranzacție a fost anulată. |

Vezi [ghidul de operare](blood/OPERARE.md) și [exemplul verificat de reconciliere](blood/request_tests.blood). Pe o instanță separată de MariaDB 12.1.2 au trecut [toate cele nouă teste extrase din documentație](results/guides/tests.txt).

## Transfer de 1 MiB

Fiecare operație trimite 1 MiB și verifică integral rezultatul de 1 MiB. Mediane din 8 runde per combinație. În fiecare rundă s-au executat 10 operații de încălzire și 100 măsurate. RAM este mediana vârfurilor de memorie rezidentă. p95 este mediana valorilor p95 din runde.

| Client | TCP/s | p95 TCP (ms) | RAM (MiB) | TLS/s | p95 TLS (ms) | RAM TLS (MiB) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Blood 0.4.0 | 313,5 | 3,41 | 10,26 | 196,7 | 5,47 | 11,07 |
| Blood 0.3.0 | 337,4 | 3,34 | 10,18 | 197,2 | 5,45 | 11,02 |
| Node.js | 304,5 | 4,87 | 81,74 | 132,1 | 17,51 | 82,69 |
| Rust | 216,5 | 5,12 | 14,82 | 155,7 | 8,05 | 16,33 |

TCP local · Viteză -7,1%, RAM +0,8% pentru Blood 0.4.0 față de 0.3.0. Intervalul de viteză al versiunii noi a fost 281,3–360,3 transferuri/s.

TLS 1.3 · Viteză -0,3%, RAM +0,4% pentru Blood 0.4.0 față de 0.3.0. Intervalul de viteză al versiunii noi a fost 179,3–217,2 transferuri/s.

| Variantă Blood 0.4.0 | TCP/s | TLS/s |
| --- | ---: | ---: |
| Modelul SQL inițial | 313,5 | 196,7 |
| Modelul SQL, BLOB inclus în comandă | 180,0 | 199,0 |
| Parametru care se schimbă | 333,0 | 214,9 |
| Parametru care se schimbă, scalar_blob | 365,2 | 220,5 |
| Parametru constant, reutilizat | 399,5 | 223,6 |

Pe TCP local, transmiterea separată a BLOB-ului a crescut mediana vitezei cu 74,2% față de includerea lui în comandă, la aceeași versiune 0.4.0. A fost mai rapidă în 8 din 8 runde. Serverul a înregistrat 110 comenzi de trimitere separată la Blood, 109 la Node.js și 0 la Rust, în mediană pe proces, inclusiv încălzirea.

Pe TLS 1.3, transmiterea separată a BLOB-ului a redus mediana vitezei cu 1,1% față de includerea lui în comandă, la aceeași versiune 0.4.0. A fost mai rapidă în 3 din 8 runde. Serverul a înregistrat 110 comenzi de trimitere separată la Blood, 109 la Node.js și 0 la Rust, în mediană pe proces, inclusiv încălzirea.

Pe TCP, trimiterea separată evită formarea unei singure comenzi mari. Pe TLS, ambele variante sunt oricum împărțite în înregistrări criptate. Diferențele dintre cele două transporturi trebuie evaluate cu datele și rețeaua aplicației. Pentru a dezactiva trimiterea separată setează `long_data_threshold = 0`.

## Operații pe secundă

### TCP local

| Scenariu | Blood 0.4.0 | Node.js | Rust |
| --- | ---: | ---: | ---: |
| Deschidere și închidere | 1.575 | 753 | 875 |
| Pool, citire și resetare | 3.495 | 2.361 | 2.799 |
| PING | 23.859 | 20.839 | 11.414 |
| SELECT cu reutilizare | 20.009 | 15.197 | 11.168 |
| SELECT fără reutilizare | 8.498 | 8.282 | 4.818 |
| Căutare după cheie | 14.060 | 11.429 | 8.085 |
| Citire a 1.000 de rânduri | 2.056 | 1.830 | 1.752 |
| Transfer de 64 KiB | 4.249 | 3.344 | 3.504 |
| Citiri cu 1 lucrător | 18.972 | 16.700 | 11.323 |
| Citiri cu 2 lucrători | 39.192 | 36.011 | 19.619 |
| Citiri cu 4 lucrători | 59.182 | 38.872 | 36.326 |
| Citiri cu 8 lucrători | 75.468 | 38.634 | 44.474 |

### TLS 1.3

| Scenariu | Blood 0.4.0 | Node.js | Rust |
| --- | ---: | ---: | ---: |
| Deschidere și închidere | 293 | 161 | 177 |
| Pool, citire și resetare | 3.152 | 1.941 | 4.980 |
| PING | 24.479 | 15.364 | 27.463 |
| SELECT cu reutilizare | 18.558 | 12.013 | 19.483 |
| SELECT fără reutilizare | 7.065 | 6.687 | 8.375 |
| Căutare după cheie | 12.208 | 9.576 | 12.464 |
| Citire a 1.000 de rânduri | 1.899 | 1.754 | 1.675 |
| Transfer de 64 KiB | 2.634 | 2.177 | 2.562 |
| Citiri cu 1 lucrător | 19.002 | 12.160 | 18.686 |
| Citiri cu 2 lucrători | 34.466 | 23.634 | 33.416 |
| Citiri cu 4 lucrători | 53.997 | 26.286 | 55.534 |
| Citiri cu 8 lucrători | 67.337 | 26.484 | 71.932 |

Mediane pe 3 runde. O citire de 1.000 de rânduri reprezintă o singură operație. Pentru clienții de referință s-au folosit conturi native.

### Autentificare în Blood

| Cont | Conectări/s TCP | p95 TCP (ms) | Conectări/s TLS | p95 TLS (ms) |
| --- | ---: | ---: | ---: | ---: |
| Blood · nativ | 1.575,0 | 0,89 | 292,9 | 3,76 |
| Blood · Ed25519 | 1.323,4 | 1,03 | 270,7 | 4,17 |
| Blood · PARSEC | 759,6 | 1,59 | 230,0 | 4,86 |

## Stabilitate timp de 10 minute

Zece procese, câte 600.000 de citiri, în total 6.000.000 de citiri verificate. Serverul a înregistrat 6.029.830 execuții pregătite, 3.000 COMMIT și 3.000 ROLLBACK, fără autentificări sau conexiuni abandonate. În plus față de citiri au fost verificate 600 transferuri binare de 1 MiB. Serverul a avut un vârf de 124,96 MiB RAM.

| Proces | Transport | RAM mediană | RAM de vârf | Privat minutul 2 | Privat minutul 10 | Δ privat |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Blood · nativ | TCP local | 8,21 | 11,28 | 13,61 | 13,60 | -0,02 |
| Blood · Ed25519 | TCP local | 8,34 | 11,41 | 13,65 | 13,65 | 0,00 |
| Blood · PARSEC | TCP local | 8,53 | 11,59 | 13,69 | 13,68 | -0,02 |
| Node.js | TCP local | 62,95 | 75,32 | 34,81 | 37,49 | +2,67 |
| Rust | TCP local | 36,77 | 38,77 | 51,15 | 54,33 | +3,18 |
| Blood · nativ | TLS 1.3 | 9,39 | 12,44 | 18,12 | 18,09 | -0,03 |
| Blood · Ed25519 | TLS 1.3 | 9,32 | 12,37 | 18,05 | 18,02 | -0,03 |
| Blood · PARSEC | TLS 1.3 | 9,32 | 12,38 | 17,97 | 18,01 | +0,04 |
| Node.js | TLS 1.3 | 68,05 | 82,68 | 80,27 | 73,46 | -6,81 |
| Rust | TLS 1.3 | 39,84 | 41,83 | 54,05 | 57,16 | +3,11 |

Toate valorile de memorie sunt în MiB. Coloanele de memorie privată folosesc mediana angajamentului privat din fiecare minut indicat. Testul s-a desfășurat la ritm fix. O observație de zece minute nu poate exclude o pierdere lentă de memorie.

## Pool după câte un transfer de 1 MiB pe sesiune

| Transport | Sesiuni | Buffere active | Buffere în repaus | RAM activă | RAM în repaus |
| --- | ---: | ---: | ---: | ---: | ---: |
| TCP local | 1 | 1,06 | 0,00 | 7,51 | 6,45 |
| TCP local | 8 | 8,50 | 0,00 | 13,74 | 5,21 |
| TCP local | 16 | 17,00 | 0,00 | 22,27 | 5,23 |
| TLS 1.3 | 1 | 1,06 | 0,00 | 6,95 | 5,91 |
| TLS 1.3 | 8 | 8,50 | 0,00 | 14,51 | 6,25 |
| TLS 1.3 | 16 | 17,00 | 0,00 | 23,19 | 6,68 |

## Memorie privată și resurse Windows

| Proces | Legătură | RAM | RAM privată | Angajată | CPU (s) | Handle-uri |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Blood · nativ | TCP | 8,21 | 3,41 | 13,61 | 24,86 | 118,0 → 117,0 |
| Blood · Ed25519 | TCP | 8,34 | 3,44 | 13,65 | 24,19 | 118,0 → 117,0 |
| Blood · PARSEC | TCP | 8,53 | 3,48 | 13,69 | 37,13 | 122,0 → 121,0 |
| Node.js | TCP | 62,95 | 31,73 | 38,31 | 20,86 | 228,0 → 226,0 |
| Rust | TCP | 36,77 | 30,89 | 54,26 | 45,58 | 106,0 → 105,0 |
| Blood · nativ | TLS | 9,39 | 3,84 | 18,12 | 26,59 | 122,0 → 121,0 |
| Blood · Ed25519 | TLS | 9,32 | 3,76 | 18,05 | 44,45 | 122,0 → 121,0 |
| Blood · PARSEC | TLS | 9,32 | 3,77 | 18,01 | 26,25 | 122,0 → 121,0 |
| Node.js | TLS | 68,05 | 34,52 | 73,07 | 33,88 | 249,0 → 247,0 |
| Rust | TLS | 39,84 | 32,79 | 57,13 | 22,36 | 107,0 → 106,0 |

RAM reprezintă memoria rezidentă totală a procesului, inclusiv paginile partajate. RAM privată arată doar paginile rezidente proprii. Memoria privată angajată de Windows poate include pagini nerezidente. Valorile sunt mediane în MiB. Nu le aduna.

Coloana CPU arată secundele de procesor consumate de toate firele procesului client în testul de zece minute. Coloana finală compară numărul median de resurse Windows deschise în minutul 2 și în minutul 10. Acesta include și alte resurse în afara conexiunilor.

## Conectări repetate fără reluare

Au reușit 6.500 din 6.500 de conectări. Contorul de pe server exclude interogările de control. Timpii includ fiecare încercare, reușită sau eșuată.

| Client | Transport | Reușite | La server | p95 (ms) | Max. (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Blood · nativ | TCP local | 1.000 / 1.000 | 1.000 | 0,90 | 1,26 |
| Blood · nativ | TLS 1.3 | 300 / 300 | 300 | 4,34 | 4,70 |
| Blood · Ed25519 | TCP local | 1.000 / 1.000 | 1.000 | 1,24 | 1,89 |
| Blood · Ed25519 | TLS 1.3 | 300 / 300 | 300 | 4,46 | 4,87 |
| Blood · PARSEC | TCP local | 1.000 / 1.000 | 1.000 | 1,89 | 22,88 |
| Blood · PARSEC | TLS 1.3 | 300 / 300 | 300 | 5,34 | 5,90 |
| Node.js | TCP local | 1.000 / 1.000 | 1.000 | 1,85 | 4,05 |
| Node.js | TLS 1.3 | 300 / 300 | 300 | 6,77 | 7,92 |
| Rust | TCP local | 1.000 / 1.000 | 1.000 | 1,67 | 5,19 |
| Rust | TLS 1.3 | 300 / 300 | 300 | 6,52 | 7,50 |

### De ce apăreau 91 de conectări pe secundă

În seria din 0.2.0, unele conectări TCP pe Windows așteptau aproape 15 ms până când socketul putea fi folosit pentru scriere. Într-o probă separată cu 100 de cicluri, conectarea a consumat 500,3 din 563,5 ms. Inițializarea sesiunii a durat 16,8 ms în total.

MariaDB trimite primul mesaj. Din 0.2.1, pe Windows, driverul îi acordă până la 5 ms pentru a sosi, apoi verifică starea conexiunii. În cele trei runde noi, 0.4.0 a avut o mediană de 1.575 cicluri/s pe TCP. Seriile istorice au fost măsurate separat.

La 1 MiB pe TCP, Node.js obținea 258,0 transferuri/s în seria inițială, iar Blood 0.2.0 obținea 179,6. Atunci, Blood includea blocul în comanda de execuție. Am izolat costul în 0.4.0, schimbând numai modul de trimitere. Mediana a fost 180,0 transferuri/s cu blocul inclus și 313,5 cu blocul trimis separat. Pentru TLS, efectul a fost diferit. Vezi secțiunea 06.

## Verificări și revenire după erori

| MariaDB | Teste trecute | Dintre care pe server | Conectări separate |
| --- | ---: | ---: | ---: |
| 10.11.14 | 76 | 54 | 4 |
| 11.4.5 | 76 | 54 | 4 |
| 12.1.2 | 77 | 55 | 6 |

| Scenariu | Recuperări | Mediană (ms) | p95 (ms) |
| --- | ---: | ---: | ---: |
| Sesiune expirată · TCP local | 10 | 2,16 | 2,68 |
| Timp depășit · TCP local | 10 | 1,89 | 2,06 |
| Sesiune expirată · TLS 1.3 | 10 | 4,95 | 5,95 |
| Timp depășit · TLS 1.3 | 10 | 4,82 | 5,55 |

Toate cele 77 de teste pe 12.1.2 au trecut și în modurile de protecție a memoriei guard și guard=underflow. La pierderea confirmării după COMMIT, observatorul a găsit o singură actualizare. În acest caz, verifică rezultatul pe o sesiune nouă înaintea oricărei reluări. Vezi [testele](blood/TESTING.md) și [metoda de măsurare](README.md). [Blood 0.0.28](https://github.com/anomalyco/blood/blob/v0.0.28/README.md) recomandă evitarea criptografiei și TLS în producție.
