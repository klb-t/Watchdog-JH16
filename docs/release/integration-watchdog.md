# WatchDog — plan włączania gotowych zmian

Inwentarz z 3 grudnia 2026 obejmuje 200 wyników z kolejki, ułożonych w 48 serii. Punktem wyjścia jest `58a0c93bd0135e3715dcbc4d92fb80e61bd31215` na gałęzi `integracja/watchdog-1203`. Ewidencja obejmuje również wyniki zastąpione i wstrzymane.

Każda seria przechodzi testy na wspólnej bazie, po czym Ops zleca przegląd dokładnego commitu. Wynik ADMIT wyznacza stan dopuszczony do dalszej integracji. Wynik WITHHOLD wstrzymuje daną zmianę. Gdy poprawka zastępuje wcześniejszy wynik, do integracji trafia ostatni dopuszczony stan całego zakresu.

Wiele wyników powstało na bazie `b8586a456cccb5ebd756fc533c22a14073510b00`, która zawiera setki zmian poza bazą tej gałęzi. Przed włączeniem serii trzeba sprawdzić jej rzeczywiste zależności w kodzie i wyodrębnić potrzebne, dopuszczone zmiany. Zależności poniżej pochodzą z kolejki. Numer wskazuje serię w tym planie, a „poza spisem” wskazuje wynik spoza 200 pozycji.

## Stan i miejsce wznowienia

Pierwszy przegląd serii 01 wstrzymał stan `4387ce023cfb342742961ec2f9dd9902913a624c`. Jeden uszkodzony zapis blokował odczyt całej listy obserwowanych źródeł. Poprawka w gałęzi `integracja/watchdog-1203-c1` liczy zmiany na podstawie dziennika. Widok konkretnej zmiany nadal sprawdza oba zapisy. Odświeżenie listy zachowuje dostęp do sprawnych źródeł, także po błędzie wybranego źródła. Przeszły 23 testy historii i obserwacji, w tym test rzeczywistych tras odczytu. Test w rozmiarze telefonu potwierdził odświeżenie listy po błędzie, otwarcie sprawnego źródła i zachowanie obu znaczników przeczytania. Dane w testach były syntetyczne.

Drugi przegląd wstrzymał stan `6b0dda6501034372e2a32885994925f4ad40d775`. Po udanym zapisaniu przeczytania i odmowie odczytu kolejnej partii ekran wyświetlał poprzednią partię z aktywnym przyciskiem oraz stary licznik. Na gałęzi `integracja/watchdog-1203-c3` potwierdzenie zapisu zamyka przeczytaną partię. Lista pobiera aktualne liczniki niezależnie od szczegółów, a odmowa odczytu ma osobny komunikat. Test w rozmiarze telefonu sprawdza zapis pierwszych 20 zmian, odmowę pokazania kolejnej, zaktualizowany licznik i dostęp do drugiego źródła. Znacznik przeczytania pozostaje zapisany po odmowie. Seria 01 czeka na niezależny werdykt dla tego stanu.

Przegląd r2 wstrzymał `b818e54b8319aeb3475165715d3421c9dbe9a5f7`, ponieważ włączenie obserwacji z otwartej wcześniej historii próbowało sprawdzić starszą zmianę sprzed początku obserwacji. Poprawiona seria wyznacza początek na podstawie końca dziennika w zweryfikowanym kontekście. Nadal sprawdza treść obu zapisów przy otwarciu zmian. Na ekranie można wstrzymać i wznowić obserwację także po odmowie otwarcia szczegółów. Test lokalnego API i trzy testy przeglądarkowe w rozmiarze telefonu objęły te przypadki, zapis przeczytania i dostęp do drugiego źródła. Przeszły 24 testy historii i obserwacji, sprawdzenie typów i budowa aplikacji.

Gałąź `integracja/watchdog-1203-c4-public-base` przenosi te trzy wcześniejsze commity na aktualny publiczny `main` `b3642846e02494abffed61694193adc059373aa0` i dodaje poprawkę do przeglądu r3. Wcześniejsze gałęzie zachowują oryginalną historię serii. Rozwiązanie konfliktów w widoku zachowuje polski i angielski zestaw tekstów z publicznej wersji.

Niezależny przegląd r3 (`d65c1d6918815033dc93cd84b30a20aabd843ac3`) dopuścił serię 01 w stanie `47c30b185b6f7d50013783c3604f31c78eb7b6ca`. Lokalny `main` został przesunięty do tego commitu, a SHA przekazano Ops do skanowania przed publikacją.

Seria 02 łączy osobne strony ocen i szkiców oraz ponawianie odczytu katalogu. Przeszło 16 testów jednostkowych, integracyjnych i przeglądarkowych, sprawdzenie typów i budowa. Próba na lokalnym serwerze z bazą SQLite potwierdziła zapis oceny i niewysłanego szkicu, odczyt po przeładowaniu oraz pobranie tekstu na ekranie telefonu. Testy używały danych syntetycznych. Niezależny przegląd (`45da27e30c13da084ee88d2daf6cf1d523ada9d7`) dopuścił serię w stanie `3b0a7f2625ae032ea08ec4e269f197cc2f8ddd3b`. Lokalny `main` został przesunięty do tego commitu, a SHA przekazano Ops przed skanowaniem koordynatora.

Seria 03 dodaje odczyt zapisanego planu według pełnego identyfikatora, także gdy starszy plan wypadł z listy ostatnich 30. Test korzysta z mechanizmu sesji kont dostępnego na tej bazie. Przeszło 14 testów odczytu planu i ustawień na danych syntetycznych. Potwierdziły zachowanie treści, skrótu i potwierdzenia uruchomienia planu oraz odmowę odczytu bez odpowiednich uprawnień. Niezależny przegląd (`d5ab345902aecd722aee8a396bece441c08ce211`) dopuścił serię w stanie `ddcffd77722d83bb018699b51a4bcb992fef39a2`. Lokalny `main` został przesunięty do tego commitu, a SHA przekazano Ops przed skanowaniem koordynatora.

Seria 04 łączy niezależny odczyt gotowości źródeł, potwierdzenie zapisu ustawień, zachowanie potwierdzenia po uruchomieniu planu i ponowne otwarcie zapisanego planu. Testy używają sesji kont dostępnych na tej bazie i danych syntetycznych. Na hoście ARM przeszły 22 testy, sprawdzenie typów i budowa aplikacji. Próby na ekranie telefonu potwierdziły działanie kreatora podczas błędu źródeł, ponowienie zapisu ustawień po konflikcie i otwarcie starszego planu bez ponownego uruchomienia. Zmiana konta usuwa wynik oczekującego odczytu.

Niezależny przegląd wstrzymał serię 04 w stanie `4706ab1232cb488b9112b3efcc3b6917305df9da`. Po konflikcie zapisu, odświeżeniu strony i ponownym otwarciu planu znikał przycisk zapisu zakończenia konfiguracji. Poprawka pokazuje ten przycisk na podstawie zapisanych ustawień. Przycisk odczytuje bieżącą wersję ustawień i zapisuje wyłącznie zakończenie konfiguracji. Test na ekranie telefonu sprawdza zachowanie pierwotnych odnośników, jeden zapis ustawień z bieżącą wersją, jedno uruchomienie planu w całej próbie oraz zniknięcie przycisku po udanym zapisie i ponownym otwarciu. Test potwierdził błąd na wstrzymanej wersji. Na hoście ARM po poprawce przeszły 22 testy, sprawdzenie typów i budowa aplikacji.

Niezależny przegląd r2 (`8e5a24c38c4a152623bbed42211e3b7df2514c25`) dopuścił serię 04 w stanie `5922aa901f77f9482690ba657664a81c0cb6f47b`. Lokalny `main` został przesunięty do tego commitu, a SHA przekazano Ops przed skanowaniem koordynatora.

Seria 05 łączy przygotowanie importu granic, wyszukiwanie w wybranej wersji, wybór wersji o tej samej nazwie, potwierdzenie zatwierdzenia po błędzie odczytu i weryfikację zapisanego pliku. Testy ekranowe korzystają z mechanizmu dostępu publicznej bazy. Przeszło 14 testów na devboksie oraz budowa i 20 testów na Oracle ARM. Próby w przeglądarce używały danych syntetycznych oraz dołączonego pliku Natural Earth. Seria 05 czeka na niezależny przegląd. Po dopuszczeniu następna jest seria 06 o legendzie i dopasowaniu obszarów.

Niezależny przegląd (`ae3ff332ac9915d94b7dc63b0f682a48831968b5`) wstrzymał serię 05 w stanie `2a3e081efb47cf345da754ca219b15e65c1ccd5f`. Zapis zatwierdzenia mógł się udać, po czym powtórny odczyt zwracał błąd. Odpowiedź korzysta teraz ze sprawdzonej wersji i wartości zapisanych w tej samej transakcji co zdarzenie audytu. Test lokalnego API potwierdził jeden zapis i zgodność odpowiedzi z późniejszym odczytem. Osobny odczyt nadal odrzuca zmienione bajty. Na hoście ARM przeszło 21 testów, sprawdzenie typów i budowa aplikacji. Próba w rozmiarze telefonu potwierdziła zachowanie potwierdzenia po przerwie w odczycie listy. Poprawiona seria czeka na niezależny przegląd r2.

Niezależny przegląd r2 (`c20c7852842393f918094e42091dcaf8f7380036`) dopuścił serię 05 w stanie `365715b0aaee194ca6ba72d696bf33c82193fc7c`. Lokalny `main` został przesunięty do tego commitu, a SHA przekazano Ops przed skanowaniem koordynatora.

Seria 06 zachowuje precyzję progów w legendzie, pokazuje wiersze przypisane do tego samego obszaru i pozwala wyszukać niedopasowane wiersze po identyfikatorze. Na hoście Oracle ARM przeszło 27 testów geografii i granic, sprawdzenie typów oraz budowa aplikacji. Próba w rozmiarze telefonu objęła zmianę podziału z dat na języki, odczyt dokładnych wierszy i sprawdzenie, że te czynności nie zmieniają zapisanych danych ani zaznaczenia na mapie. Testy korzystały z danych syntetycznych oraz dołączonego pliku Natural Earth. Seria czeka na niezależny przegląd. Po dopuszczeniu następna jest seria 07 o wierności importu CSV i TSV.

Niezależny przegląd (`4250db3a510f4259f0e0f9cf6017c7d2ff38b535`) dopuścił serię 06 w stanie `f2e73bcf80b29b7d2d89bd326f6486dfae6cc8c0`. Lokalny `main` został przesunięty do tego commitu, a SHA przekazano Ops przed skanowaniem koordynatora.

Seria 07 łączy import plików CSV i TSV, zachowanie pustych rekordów i dokładnego zapisu liczb oraz ponowne sprawdzenie mapowania po zmianie źródła lub separatora. Na hoście Oracle ARM przeszły sprawdzenie typów, budowa aplikacji i 40 testów na danych syntetycznych. Próba w rozmiarze telefonu potwierdziła zapis jednej prywatnej propozycji w SQLite, odczyt po przeładowaniu, odtworzenie oryginalnej treści oraz rozróżnienie między zerem, pustą komórką i wskazanym brakiem. Stan w gałęzi `codex-fala/q-integracja-watchdog-1203-c12` jest przeznaczony do niezależnego przeglądu. Kolejna jest seria 08 o spójności wartości obserwacji w bazie.

Niezależny przegląd `fb26152ea1664b9e603ef27f35410cc819559ae9` wstrzymał serię 07 w stanie `0e171ae6c0a463a40314282916549867d9d5ce7e`. Poprawka `c13` pokazuje przy wyborze pliku, dlaczego import odrzucono i że formularz nadal zawiera wcześniejsze dane. Plik CSV lub TSV z błędnym kodowaniem UTF-8 jest odrzucany przed zmianą treści lub separatora. Na hoście Oracle ARM ponownie przeszły sprawdzenie typów, budowa aplikacji i 40 testów. Próba w rozmiarze telefonu objęła plik większy niż 1 MB, oba formaty z błędnym kodowaniem i zapis jednej prywatnej propozycji z oryginalną treścią poprawnego pliku TSV. Seria w gałęzi `codex-fala/q-integracja-watchdog-1203-c13` czeka na ponowny niezależny przegląd 07 r2 przed przejściem do serii 08.

Niezależny przegląd r2 (`023e163169de6758575b6a96ccff740ef24cfbff`) dopuścił serię 07 w stanie `736631bf1b064349756f42e0cad68cea5b256126`. Lokalny `main` został przesunięty do tego commitu, a SHA przekazano Ops przed skanowaniem koordynatora.

Seria 08 przenosi zmianę repozytorium obserwacji i jej test bez konfliktów. SQLite zachowuje prawidłowe zero, wartości ze znakiem i zapisane powody braków. Przed zapisem sprawdzana jest cała partia, a błąd zapisu wycofuje również utworzenie serii danych. Odczyt wadliwego rekordu zgłasza błąd i zachowuje oryginalny zapis. Przeszły 32 testy repozytorium, akwizycji i replikacji na devboksie z Node 22. Testy korzystały z danych syntetycznych oraz zachowanego eksportu JH16. Na hoście Oracle ARM przeszły sprawdzenie typów i budowa aplikacji. Kolejna jest seria 09 po niezależnym dopuszczeniu serii 08.

## Serie

### 01. Spójność historii obserwowanych źródeł

- `q-wd-source-watch-verified-change-pairs` — `506bb7a861b299f3416ef7f95b19f3da235cd5fa`

### 02. Stronicowanie i oceny dostępu do źródła

- `q-wd-source-history-cursors` — `8c863b4356b42f5828288e5b72fbfdadfbc6af56`
- `q-wd-source-history-browser` — `4d48b81c7167fa21459df9f978619d28598c1d68`
- `q-wd-source-access-overview-recovery` — `690a25350a6f08708488154b7f855c0408a7296e`

### 03. Odczyt zapisanego planu konfiguracji

- `q-wd-saved-setup-plan-read-api` — `1b22c85151e7644f811a1a8832a7c02b98af37df`

### 04. Kreator konfiguracji i wznawianie planu

Zależności z kolejki obejmują `q-wd-saved-setup-plan-read-api` (03).

- `q-wd-setup-readiness-isolation` — `235f27d3bf90cbaf0935746e4f35ebffc1710c76`
- `q-wd-configuration-settings-save-receipt` — `d3ae21ac58d31e0722aa7fd00e5c8b74538e2146`
- `q-wd-plan-launch-receipt` — `9d494777e032cb75ce999d59d79456bf6008f097`
- `q-wd-saved-setup-plan-resume-ui` — `1c38374bea8792aaa1e5f7f876d4326a85db9fd6`

### 05. Warstwy geograficzne i potwierdzanie wersji

- `q-wd-geometry-import-revision` — `44c1eaa521b4b378ad3040cca254893566999102`
- `q-wd-geometry-feature-finder` — `7c3e26089e20ff5a10417d483db75a20858d88ee`
- `q-wd-geometry-version-identities` — `f75e900b5472cffc19bad18be743f66f5e3e1821`
- `q-wd-geometry-approval-receipt` — `bd6a3ddd53660518c3e747a0860df425a11e9d3b`
- `q-wd-geometry-pinned-byte-read` — `4228bab3044414dffc1508846223710ad3c6b153`

### 06. Legenda i kontrola dopasowania obszarów

- `q-wd-region-legend-precision` — `1982c00eeb83f9b75138fce3cc5116d208ea3305`
- `q-wd-region-join-inspection` — `8576372b279eb197dddf5ec1e5281ce19c14f58d`
- `q-wd-region-unmatched-row-lookup` — `c8640b56dec1dbe2cffc37c114d8cd3b804618ef`

### 07. Wierność importu CSV i TSV

Seria korzysta z mapowania kolumn i jawnych znaczników braków z `283024f9c84557fe5b16cdc3a40b784ee80e6124`. Limit pliku pozostaje równy 1 MB. Odczyt poprawnego pliku UTF-8 zachowuje jego oryginalną treść, w tym początkowy znacznik UTF-8 i zakończenia wierszy. Odrzucenie pliku z powodu rozmiaru lub kodowania pozostawia poprzednie dane i separator w formularzu. Kolumny zawierające wyłącznie wartości utajnione zachowują powody braków.

- `q-wd-csv-number-fidelity` — `241e89e41fee673b54f7350bf16ffec5df1421f6`
- `q-wd-csv-draft-freshness` — `33c911c3e2082e0080da7a695ab0663fd80fffba`
- `q-wd-csv-empty-records` — `ef4e23ed30894b31209180841a2a26aa30cac41a`
- `q-wd-tsv-upload-review` — `1752824d7686a8affeb2eecfd5da1fdac0dacb15` (wynik uzupełniający spoza spisu)

### 08. Spójność wartości obserwacji w bazie

- `q-wd-observation-integrity` — `91874fef4ced4618e9b8f6d38f204eefbbd33468`

### 09. Wznowienie i dostępność radaru replikacji

Wersja do przeglądu odtwarza silnik, odczyt archiwum, migracje i ekran z prywatnej podstawy Radaru `0646cf817ea8cb09831eec262919b6eb4ac02955`. Stosuje ograniczenia i anulowanie żądań z `65d7e00ba942a26d820fd54d4a01d8ad4caa2022` oraz ekran z poprawkami przejścia dalej, dostępności i cofnięcia uprawnień. Radar jest domyślnie wyłączony. Zwykły odczyt korzysta wyłącznie z zapisanych odpowiedzi właściciela.

Przeglądy wstrzymały `e20f5763ff5cf8096f70faaaa527125990e1b5c6` z dwóch powodów. Test aktualizacji bazy kont kończył się na sprawdzeniu listy migracji. Lista testu obejmuje teraz 052 i 053, dzięki czemu test sprawdza też zachowanie zapisanych danych, uprawnień i sesji. Z kolei próba `q-wd-radar-middleware-test` (`b8586a456cccb5ebd756fc533c22a14073510b00`) pozostaje poza zakresem dopuszczenia serii 09. Wróci do przeglądu po dołączeniu wspólnego limitu API i uruchomieniu źródłowej próby na tej warstwie.

Osobny test `radar_account_roundtrip.test.ts` sprawdza istniejące sesje kont i limit równoczesnych odczytów Radaru. Obejmuje oddzielne odczyty dwóch kont, komunikat z czasem czekania i ponowienie po decyzji użytkownika. Test jednostkowy sprawdza tekst odpowiedzi wspólnego limitu API. Niezależny przegląd `87a00c68a42888308baee4adf94ddb9a27c9b297` dopuścił `83c7344fd9a1dfb71dbede16c537d7f8e0c47d8f`. Lokalny `main` wskazuje ten commit. Ops dostał jego SHA do sprawdzenia przed publikacją.

Na devboksie przeszło 61 testów Radaru i 13 testów aktualizacji kont oraz migracji. Próby na danych syntetycznych objęły także rzeczywistą trasę Radaru w Chromium, zachowanie danych i uprawnień starszych kont oraz bezpieczne cofanie migracji.

- `q-wd-radar-independent-review` — `0b2a5a345847422dc369c3e1b226576a21c9f4b4` (przegląd źródła)
- `q-wd-radar-followup-contract` — `38e62ff2675448946acbd4dda6ccf9c65ae45623`
- `q-wd-radar-followup-review` — `38e62ff2675448946acbd4dda6ccf9c65ae45623` (przegląd źródła)
- `q-wd-radar-accessibility` — `85282945764a79761bb7dc6f35ffcd2b4cf19260`
- `q-wd-radar-accessibility-review` — `85282945764a79761bb7dc6f35ffcd2b4cf19260` (przegląd źródła)
- `q-wd-radar-withdrawn-access` — `38ed95cf4938a6ecac72ee31b85b60ec6bd8aa1c`
- `q-wd-radar-archive-cancel` — `e979118244ae18e10f54432d966cfc42c1e23423`

### 10. Protokół i lokalna weryfikacja pilotażu radaru

Wersja r2 zastępuje pierwszą w obu plikach. Seria czeka na niezależny werdykt dla protokołu r2. Weryfikator i próbnik korzystają z jego plików w testach, a kolejne narzędzia korzystają z tych modułów lub z zatwierdzonych bajtów protokołu. Żadna zmiana z tej serii nie weszła do bieżącego kandydata.

Zależności z kolejki obejmują też `q-wd-radar-v3-review-index-verify` (`bf91b497c7484d7dfe0d27b3caf235921787dbd5`) i `q-wd-radar-v3-review-index-digests` (`6dfbeacbca790ce7c6d894f83cf77135f82d5adb`).

- `q-wd-radar-pilot-v3-protocol` — `05a4244209f41b07aeb0754c4a57a0037a256308` (zastąpiony przez r2)
- `q-wd-radar-pilot-v3-protocol-r2` — `3e930bde1810f31f6d6691e9bf4bbbc2839fc457` (wstrzymany do potwierdzenia werdyktu)
- `q-wd-radar-v3-registration-verifier` — `997266c62d42b241f348dd567480b1f6ab7c7622`
- `q-wd-radar-v3-offline-sampler` — `7a1e66238282b4aa23370c545cb7215fb9261647`
- `q-wd-radar-v3-frozen-frame-replay` — `07ccf59a58acc2d1d9588683e11ac3544989d1fd`
- `q-wd-radar-v3-paper-plan-preflight` — `ebc1b52ae381cf752f588897f338ba30a0a49d69`
- `q-wd-radar-v3-paper-retained-receipts` — `aa1c3bc9bc9ef7647a5a6a5159241f8598842cff`
- `q-wd-radar-v3-source-plan-preflight` — `5b6784b4b4e940f4fda74083fa36ac57a86cf3e1`
- `q-wd-radar-v3-source-probe-receipts` — `8cb5d4f0cf8bc5061b6ec78020d9adbc5cf7c56b`
- `q-wd-radar-v3-blind-evidence-index` — `b5b51b5816dfe262d4e9e5ed9ad28b7085d00a9f`
- `q-wd-radar-v3-independent-index-coverage` — `eb133f0db86c986f0fe232ddb75636288212523a`
- `q-wd-radar-v3-coverage-report-verify` — `d0dee7485aebac3c6dd955bd27b3e9b2d46d9a81`
- `q-wd-radar-v3-freeze-inventory` — `a56d19030e827b9e98fa1bbcf1c56e7d092889ba`
- `q-wd-radar-freeze-commit-check` — `61961033f54ac7b1f5d709ae4d7f7ebd66d01fa3`

### 11. Powiązanie archiwum radaru z danymi wejściowymi

Seria czeka na wybranie podstawy dla odtwarzania archiwów z listopada. Oba wyniki wymagają `scripts/radar_pilot_plan.ts` i archiwum pierwszego pilotażu, a drugi również bazowego analizatora, jego reguł i archiwum drugiego pilotażu. Ścieżki te występują w prywatnej historii pilotażu spoza planu i nie ma ich na dopuszczonej bazie 9-r2. Dołączenie ich i ocena danych archiwalnych wymagają osobnego zakresu.

- `q-wd-radar-archived-account-reconcile` — `a3c047454720cbe76f57d31302fe0eef8e7b0794`
- `q-wd-radar-archive-input-binding` — `d983952b01437a0bcd049242e0179a77960a2993`

### 12. Kwalifikacja źródeł do replikacji RPP i SSRP

Seria niezależna od pilotażu Radaru. Na bazę dopuszczonej 9-r2 przeniesiono dwa pliki źródłowe bez zmian treści. Sprawdzenie offline potwierdziło bajty 34 zachowanych plików, 100 wpisów katalogu RPP, 21 nazwanych replikacji SSRP i 94 historyczne decyzje kuratorów. Osobne próby potwierdziły odmowę po zmianie przypiętej sumy źródła i po zmianie treści wydania. Kwalifikacja do Planu B pozostaje nieustalona. Niezależny przegląd dopuścił commit `e4d7350ccf438d67fa360a896354ee2a3585a316` (werdykt `afd25a5a7060afa0d897310a868131d5852a620e`). Lokalny `main` przesunięto do dopuszczonego commita, a SHA przekazano zespołowi Ops.

- `q-wd-rpp-ssrp-source-eligibility` — `851bba7fc0244a46093c48859b97e06a698e6efd`

### 13. Dane temperatury NOAA i odczyt komórek

Serię przeniesiono na dopuszczoną bazę 12. Dołączono wyłącznie zmiany NOAA z zależności `q-wd-radar-noaa-temperature` (`cd598308036aaf226161ef7be8bacc5c2a82abc3`, `b0ad5d117812249318c6d965d633e902cfa16525`, `e54ca0f52da8ec586034860ffe9f79e97ed71d52`) i cztery wyniki poniżej. Zachowano oryginalne bajty plików NOAA, wraz z odstępami w przypiętej instrukcji źródłowej.

Testy na zachowanych danych przeszły import i odczyt 540 wierszy w lokalnym API, podgląd trzech stacji oraz odczyt wpisów w archiwum. Testy API korzystają z obecnej bramki dostępu i limitu treści żądania. Eksport propozycji jest sprawdzany przez oczekiwaną odmowę, a mapę rysuje właściwy moduł podglądu. Konta, magazyn i próby zmienionych danych są testowe.

Niezależny przegląd (`b86d0016ea1e9039a778b418ab2aa4392f748aa5`) dopuścił serię w stanie `4ed35b1b06e75eb19da6e3f7dc4067fb7d9c6b41`. Lokalny `main` został przesunięty do tego commitu. Przegląd odnotował błąd opisu pod legendą liczbową we wspólnym module mapy z wcześniejszej wersji.

- `q-wd-noaa-workbench-import` — `95345ea860126368bbc29bee6ec5d357b2b75b00`
- `q-wd-noaa-reference-evidence` — `79902f9b04031b86629db527ad5ac43b15fc48d2`
- `q-wd-noaa-station-map` — `27be83be4724307206e947c46ffebed9b4983f91`
- `q-wd-noaa-raw-cell-locator` — `42806dcfb09b4815db7bdc5ac1f2b2d71c5e2054`

### 14. Dane przepływu USGS i odczyt pomiarów

Seria dołącza zamrożony zbiór przepływów USGS z zadania `q-wd-radar-usgs-streamflow` (`8e7217b87ff7a28f73511d79b3b1648bfd981c7a`, `598ab2c8d1bbb53b39cc4105ad7a0bd95f82c6d3`, `65ad612357623764fa824f5a2a15bad4450f07e6`) oraz wyniki poniżej. Sprawdzono zgodność bajtów archiwum z gałęzią źródłową.

Na devboksie przeszło 16 testów i sprawdzenie typów. Import lokalnego API zapisał 25 sezonów i 152 dni sezonu 2024 jako prywatne propozycje. Odczyt po dacie odnalazł oryginalny wpis z 29 lutego i sprawdził jego powiązanie z archiwum. Zmienione bajty powodowały odmowę odczytu. Próby API korzystały z obecnej bramki dostępu i podpisanych sesji. Konta, lokalna baza i uszkodzone kopie były syntetyczne. Niezależny przegląd `0b14985b56428f346a7f33df61d699adbfb63b47` dopuścił serię w stanie `750039e602da06bfe4619e02f9af03fcad32526c`. Przed publikacją przykład polecenia w materiale RPP i SSRP otrzymał ścieżki względne. Przeszła ponowna weryfikacja 34 zachowanych plików, 100 wpisów RPP, 21 replikacji SSRP i 94 decyzji kuratorów. Lokalny `main` w stanie `ef14ffb6099cfa6fad2b175759ad75ae3344da1b` przekazano Ops.

- `q-wd-usgs-season-evidence` — `6adb1ce8995485e834c2c71a249ec3dbe723a03f`
- `q-wd-usgs-season-workbench` — `bab98d26cecd3d980275921afb90dff8abdc3874`
- `q-wd-usgs-daily-workbench` — `6871111d2138b88db6139b831e83d15900c7e5d7`
- `q-wd-usgs-raw-day-locator` — `cd23a44247086b92bbb5bfef212308e93149283a`

### 15. Dojazdy ze spisu i geografia ACS

Seria dołącza zamrożone tabele ACS z lat 2022 i 2023 oraz obliczenia z zadania `q-wd-radar-census-commute` (`856074f4b6925f74c2198885b07a3d3cc4684b2d`, `c9cc1ba96d791aecea540021d44a9cac95d80ae3`, `33a47e3b06f5b8bbbd3726013e8c026c30aacc2b`, `70841bc20bb540a7a4af4dd48346cd39ca0fc9fc`). Ostatni wynik poniżej obejmuje też implementację odczytu komórki z `c7f4018087b0ea223fdd1ff639fb9cc194d7b689`. Sprawdzono zgodność bajtów archiwum i skryptów ze źródłową gałęzią.

Na devboksie przeszło 16 testów i sprawdzenie typów. Obliczenia odtworzyły wynik bajt w bajt. API z podpisaną sesją zachowało sześć wierszy jako prywatną propozycję, odmówiło odczytu bez sesji i ukryło zbiór przed innym kontem. Odczyt geografii zachował rok, dokładną treść komórek i położenie w oryginalnych tabelach. Zmienione bajty powodowały odmowę. Konta, lokalna baza i celowo zmienione kopie były testowe. Seria czeka na niezależny przegląd. Kolejna dotyczy dat, kategorii i skal wykresów.

- `q-wd-census-commute-workbench` — `858380f5d2da0b2dda248bd0963f7af806708c53`
- `q-wd-census-commute-cell-evidence` — `aa8ca686b6bfff0758976103c8c8302fde8d2afa`
- `q-wd-census-geography-coverage` — `a4f17b38efaefc60c875d7bc864c35fec5c32cd9`
- `q-wd-acs-geography-cells` — `c53c2aea0b2a03c443e50684ccf5de65100d8002`

### 16. Daty, kategorie i skale wykresów

- `q-wd-workbench-calendar-dates` — `77b938911d53950ac9dc37fa91b04f941e8d87be`
- `q-wd-figure-category-identity` — `9e3a92f74f97a8798d74e26b66a4490741ae8a46`
- `q-wd-calendar-range-filter` — `05a4f4f5fbccedd16d518e9ae99ed88877e1ade7`
- `q-wd-subday-axis-labels` — `8e43e90970d00292052c5ae2afddf6ed65af556f`

### 17. Wynik obliczenia figury

- `q-wd-arithmetic-figure-result` — `c11279af74e074811cdd6e02ad731eea6c7123a4`

### 18. Porównanie eksportowanych pakietów

Zależności z kolejki obejmują `q-wd-noaa-workbench-import` (13).

- `q-wd-package-source-citations` — `0f760a2fde865b978797e381d4d28310ab92601f`
- `q-wd-offline-package-comparison` — `c67e05acd908bbac9dd689876276e3ed61030ddb`
- `q-wd-package-dataset-row-diff` — `054c5feb79d9c82de424000b6c982653d07b51c2`
- `q-wd-package-column-definitions` — `a2b0affbd31036983d69be062e90c44d9d27c033`
- `q-wd-workbench-citation-diff` — `6e2bae156f532329e8dcd4c6f9f55b21e4abd6f4`
- `q-wd-workbench-source-lineage-diff` — `fa8743f770b9b5e49d07ff20be7eab2b807b8d61`
- `q-wd-package-figure-selection-diff` — `ab62521a237ba0f70e0028b87df36c1f1d9733a0`
- `q-wd-package-analysis-method-diff` — `58ade603564890801a7cf028cbf3dc77fa413a38`

### 19. Zapis metody i dokładne przywracanie danych w Workbench

- `q-wd-workbench-saved-method-binding` — `e0d7299e7e4264c1a35a399725cb27cf1b27d97a`
- `q-wd-workbench-exact-dataset-read` — `8063c61db8069162cff65537c375f36ec83ddf08`
- `q-wd-workbench-dataset-link-exact-read` — `3e45222cc5d03e6fa532b7cdc9fed810930c2687`
- `q-wd-workbench-saved-figure-exact-restore` — `5626e988bb5bf74b8720a3d77879ffeb327a326a`

### 20. Replikacja JH16 i kalibracja

- `q-wd-jh16-scatter-zero` — `c53b96ef0c2283bc029e01def3ed1dc1d4e011f9`
- `q-wd-jh16-epmc-workbench` — `cbe534887d6d6e306cab57b7787290cd94cd0ebb`
- `q-wd-jh16-evaluation-read-recovery` — `f1ddc844b6de9a5cb48e7dba3d2453844f854cbc`
- `q-wd-trends-calibration-read-recovery` — `4b637645cab0d7060f67cf3e3165f0737e591f0c`
- `q-wd-jh16-study-source-retry` — `589c3e43a76870578dd34c98ce5ba75a19eb274a`

### 21. Eksport wyników i wybór bieżącego uruchomienia

- `q-wd-results-run-switch` — `6e802c9dd85cbc62de6d46fb5fd2630f88c27edc`
- `q-wd-result-export-detail` — `07c60a3140a645543dd11c0aa144364344b25583`
- `q-wd-analysis-source-export` — `4367383924cb75aba3be5cde797a4ea49bc7c1c6`
- `q-wd-results-exact-download-links` — `1597304c8b837fda042d63ac1521fa4e1dd6aebb`

### 22. Historia uruchomień i wiązanie pobieranych wyników

Zależności z kolejki obejmują `q-wd-analysis-source-export` (21), `q-wd-replication-dossier-history` (23).

- `q-wd-run-data-tab` — `8be984e955fd783a086665318db814db55b91ee4`
- `q-wd-plan-evaluation-history` — `a0852943e56e5e04871dbe7a8511c6b168edac1e`
- `q-wd-runs-history-api` — `926ea549650cd3953bc2c6b38ca7450fcab68cf9`
- `q-wd-runs-history-browser` — `ef290ad9e73c2685e280f3377961073bff1fb791`
- `q-wd-run-provenance-resource-retry` — `64f87ced6532f28bd9dcd00481cbfd3080119b6d`
- `q-wd-run-history-refresh-snapshot` — `036e0aea708bcb3c63db46f3cfe2898b86772c72`
- `q-wd-run-detail-results-retry` — `79dc132a46ee3e505d996058bb1c30cfc6b681a2`
- `q-wd-run-history-local-id-filter` — `cb18a40bb3b1ac41cc05a4e9daa5642da697fa1d`
- `q-wd-run-raw-download-integrity` — `078b4c2b10dcbb368e6e6e6c977555454fbb75cb`
- `q-wd-run-raw-download-feedback` — `370a8a7141c2b80654b2e47eb6d2615af3e043be`

### 23. Teczka replikacji, odczyt manuskryptu i udostępnianie

- `q-wd-replication-dossier-history` — `e89f476903bdd8e1c434dc91b4314e1a2c167316`
- `q-wd-comparison-observation-detail` — `d40c311a577fb3c0562ff6565fd7492df4d3c426`
- `q-wd-measurement-launch-selection` — `cbb68956a26846ea387ef3a11b621b053e8d2af8`
- `q-wd-replication-manuscript-edition-read` — `29fc3fb49cde023dd341252e9946c033206d47fa`
- `q-wd-run-share-public-group` — `198867bdd40f035bd5183f57b1cf41e09bf3202e`
- `q-wd-dossier-evidence-graph-retry` — `a551aa77ddb973b4349b1e59bac4732b556a4b9c`
- `q-wd-target-dossier-load-recovery` — `7f2aef441fdcb5478a22e4a7230ace1cff585b38`
- `q-wd-run-share-revocation-receipt` — `1341b889f51129571168e079747dc9f00b9b59f8`

### 24. Tabele, źródła i edycja manuskryptu

Zależności z kolejki obejmują `q-wd-replication-dossier-history` (23).

- `q-wd-manuscript-markdown-table-fidelity` — `4258b37a54051086207eed364e3691c5de85499a`
- `q-wd-draft-pdf-table-continuation` — `c3595297d4f89a7eaf041be0eca594437a162edf`
- `q-wd-manuscript-source-identities` — `c9341f14a50fb5179311b715949f9b9443e94730`
- `q-wd-stored-study-tex-source-notes` — `e062876e9b706970c8abab278056ead67214557b`
- `q-wd-manuscript-edit-full-run-id` — `649e57fba8c8eed8317d5f53fb6bcf77f72dd582`

### 25. Graf dowodów i pochodzenie cytowań

- `q-wd-graph-manuscript-sources` — `42cba08b7bf1320d2ee44fc7019a98e885061a21`
- `q-wd-evidence-graph-citation-locations` — `c56c07b92c7c482c6063c0341d9207248e97b663`

### 26. Plany analizy, uprawnienie i czas pozyskania

Zależności z kolejki obejmują `q-wd-method-review-content` (poza spisem).

- `q-wd-analysis-freeze-confirmation` — `477201ae33af54c6c873900551060385b1721fb6`
- `q-wd-protocol-acquisition-time-evidence` — `f1c8a9d0c066d4e86e7a4577e2343c03750531cf`
- `q-wd-method-approval-read-recovery` — `b99ea476c0deb3bc1c477b4d49e68e6059860801`
- `q-wd-analysis-grant-expiry-instant` — `5c308530b68476f08b7a2566f4e69499dc16fd42`
- `q-wd-analysis-protocol-read-retry` — `57c9b505a1cf825ff6af9bfb82791eabbee47fa6`

### 27. Stronicowanie listy odnalezionych prac i podgląd

- `q-wd-release-ref-coverage` — `0afdd598ad69a0d24b2dfc2340c3f0a7553fbd51`
- `q-wd-works-page-api` — `0850fbffe82d2adcfaa9ebe20c41dd9e036d694c`
- `q-wd-works-page-browser` — `2410b3b1d258d8462dd313aa1065c1262416f421`
- `q-wd-works-filter-url` — `be26f02f2f5a0f2b1568f6807feb33d958d37776`
- `q-wd-works-pdf-account-switch` — `6dc79ecf963f0b2a85c591826e2f52e4eb93e5ee`

### 28. Przyjęcie publikacji i historia operacji

Zależności z kolejki obejmują `q-wd-automation-schedule-job-pages` (29).

- `q-wd-paper-intake-provenance` — `5581936777e78d6c4adbc3140f88ee58e86e0181`
- `q-wd-paper-cohort-browse` — `dd0279b1b91ed358b8030f39e31f580051b58d7b`
- `q-wd-paper-operation-result-read` — `bef3d9148ef3cd42111c2a9ae8961fb2458b230d`
- `q-wd-extractor-trial-history-read` — `a13653cc592444d0a915c340c55b47187b2edce5`
- `q-wd-extractor-explicit-zero-index` — `d4035d362e1b61aa3dbb86e5007cf29dfb88f0d1`
- `q-wd-paper-plan-exact-identities` — `29195e414fce44e2133881eb3beb856e4dcb3a16`
- `q-wd-paper-operation-history-api` — `c9524b10fd554fbff787dd19bfa49f32bf755a25`
- `q-wd-paper-operation-history-ui` — `956af8486834790021a60ff4c0ec72bb9bc85579`
- `q-wd-paper-discovery-exact-intake` — `2c977f05f41c9d9359cc380e1ee23c5dfa6ca4b3`
- `q-wd-discovery-intake-document-link` — `d7200683b3d46e3d4195f3942549264b8c41e2ca`

### 29. Historia automatyzacji i potwierdzenia

- `q-wd-automation-schedule-job-pages` — `b2ebafea25b61ba6e3dba19cd011df0cd7afdc59`
- `q-wd-automation-schedule-job-browser` — `b0697de8b41a73d79cdd7b86ef9a8a81813dbb5d`
- `q-wd-automation-summary-read-isolation` — `54bcbd917efe91b3f9df336443e758cf97b04999`
- `q-wd-automation-recorded-receipt-view` — `53abb62149718667aa37bad3550f1094f8c0f738`
- `q-wd-automation-schedule-history-head-sim` — `f7ead4134f95bf52b59de99e648b9cc6abfa126e`
- `q-wd-automation-receipt-original-recheck` — `b66527f08d7dd5935ab282fc8c84e407d91bb576`

### 30. Wybór wersji projektu i współtwórców

- `q-wd-project-revision-comparison` — `683ffa42eae99309fd07614057c235b5928add3e`
- `q-wd-project-revision-diff-download` — `2a74b1a56ecd7a577dd823dae9c56cbd013686a0`
- `q-wd-project-resource-picker-page` — `917ec623e72f3cea994704c3b42712666170a53e`
- `q-wd-project-contributor-profile-identity` — `aedf54c8ef51c6037f285fe75f361bc38e1ea8d5`
- `q-wd-project-current-revision-binding` — `bde42b49f863c405289badbba95c8dc5a6d9123b`

### 31. Obsługa wyszukiwania i związków z dowodami

- `q-wd-search-evidence-fingerprint` — `ba380907ce1f8fcf3e4663fded5c5cb5998dae8e`
- `q-wd-search-related-evidence` — `8c820adc1b6b1d08ef2d7d7ae6ff374fec59f21c`
- `q-wd-serpapi-retry-attribution` — `d38081086b371774e778cdfa9bb99bb24ff0bea7`
- `q-wd-search-exact-page-retry` — `fd551833b247d0b0127ab32bac912c33569db77f`

### 32. Szkice zaproszeń i wnioski o dostęp

- `q-wd-invitation-delivery-feedback` — `06670a01293c073988ab1e623aa5d8cca3eb3da4`
- `q-wd-invitation-kind-drafts` — `079d4f4990750b04e2a40f08648be1a50febc9d2`
- `q-wd-share-link-selection` — `6196e4cf0edc03f85e8af5518baab2e611eb29b2`
- `q-wd-invitation-mail-draft-file` — `181cf565d310fb34f7afd90801e5d468e9c7f1cd`
- `q-wd-invitation-manual-copy` — `b607167cc560356bd8f8c92bf1249fd788c84278`
- `q-wd-access-application-receipt` — `0f3eeaeb2b631d4fae36786d978a8fefcfc5aea5`
- `q-wd-share-redeemed-full-run-identity` — `4c48082b255ff779fb5550a2bddf6625c8dae8b2`
- `q-wd-access-admin-principal-view` — `6fbdaa0dca54b1d42b37b061b39a8ee878334505`
- `q-wd-join-preview-retry` — `f1745ec0a1af4d0fadfe1105f729d9f87b1306a2`

### 33. Kody logowania i próby ponownego wysłania

- `q-wd-smtp-email-code-roundtrip` — `7521f74048e1b8bce8666145b4bcec1175fe6a8e`
- `q-wd-email-code-resend-recovery` — `c022327910ef22cc0be385d39813ee12facc08c3`
- `q-wd-email-code-diagnostic-phases` — `edb4c57fe81ec9229c84a910468713083e44fe76`

### 34. Odczyty archiwum diagnostyki

- `q-wd-diagnostic-archive-pages` — `6628295dc257f67045e11efe61fefdc49c217af1`
- `q-wd-trace-error-inspector` — `6ccf2d15407310a635ad7ddbe05be8928bf7837f`
- `q-wd-diagnostic-trace-read-retry` — `cfac51c4aad25a90cf5a1d89c0623ddb15f65675`

### 35. Potwierdzenia w skrzynce obserwowanych źródeł

- `q-wd-source-watch-reconcile` — `d7322dbf83198f1b50c07f491962af34a5b6dd88`
- `q-wd-source-watch-context-receipt` — `8f825c3cbb3e21030d2f7a10dbc6e734ea7d7b6d`
- `q-wd-watch-inbox-full-identities` — `4742f484939bd2948c14fe8a6cb6914f3faf83df`

### 36. Porównywanie pełnych wartości źródłowych

Zależności z kolejki obejmują `q-wd-substance-memory-selection-read` (41).

- `q-wd-source-change-full-value` — `0f17edaf308cdb7237fcbc7a627d4fa002b686fc`
- `q-wd-source-history-exact-comparison-retry` — `8b281811eb7a2a460f808d7cacece7a4d35ba872`
- `q-wd-source-comparison-path-lookup` — `ed033ad6844d612386c4ea4947bfd792d98ae79a`

### 37. Zapisane badania i ponowne wykorzystanie dowodów

- `q-watchdog-component-language-packs` — `6217e416184227c1c1c5bb1631acf97d5524143b`
- `q-wd-stored-project-picker` — `69ed6780d54e99bcac371a2aea8f729c8d38cb53`
- `q-wd-stored-study-document-retry` — `64118bd053a6599298abaa3ad73ebe14171e5044`
- `q-wd-stored-study-catalogue-identities` — `bfc9a6ae8cd89b29ed7dd4cad8de733ace8c49f3`
- `q-wd-stored-request-exact-detail` — `cf1527ebf4fbcbb560dbe90bf1786a44bd2735b7`
- `q-wd-stored-reuse-study-links` — `00bc861243d4506149717060cb728cc8d9552ec1`
- `q-wd-stored-reuse-request-link` — `d8f592810129f44cf741423621a7507b58179897`

### 38. Import danych ekstrakcji i potwierdzenia

- `q-wd-extraction-template-save-recovery` — `4d349266810a5e17986fd802d0b809c0a1c9a7d3`
- `q-wd-extraction-dataset-receipt-identity` — `65169aeb44195afee85d1c155ebeec46febda7d0`

### 39. Odczyt archiwum historycznego i potwierdzenie importu

- `q-wd-historical-archive-file-finder` — `94c8dfeb7dd71407139009065dc5b1239d59c704`
- `q-wd-historical-import-receipt` — `4ac0efc57f00b367883603f02ea4c229b6889da2`
- `q-wd-historical-archive-read-revocation` — `7b037c294f47fb3d1ecc8d8c2d0cbd28475d4a35`
- `q-wd-historical-original-download-feedback` — `2e36a5ce0f29c9edecf41241ffbef61a191ddf08`

### 40. Tekstowe wnioski badawcze i odsyłacze do uruchomień

- `q-wd-text-request-refresh-recovery` — `7e2ec223e9722d8fa0d4d3bdc9ece0f9bdb409a5`
- `q-wd-text-request-launched-run-links` — `ab8f4a83786e05129afa9c3d365a02f950c68284`

### 41. Pamięć substancji i katalog powiązanych odniesień

- `q-wd-substance-memory-selection-read` — `bcfcbfb0adcd34c658962ddca2d597892e02fdf0`
- `q-wd-reference-deep-link-feedback` — `5f7b7a11706a70a1ddb71f8d690932f143f5e77b`
- `q-wd-compound-synonyms-expand` — `3da1e93a5b2d5dcc92efb35003863412a13b9ed9`

### 42. Odczyty odnośników w narzędziach terenowych

Zależności z kolejki obejmują `q-wd-reference-review-catalog-isolation` (poza spisem).

- `q-wd-responder-session-bound-results` — `fabfed045ed27959cd80e26dc94344531d65b158`
- `q-wd-field-imported-reference-read-recovery` — `e2d08fe29e5be23c872fb73792973ad98cf0d87e`
- `q-wd-field-related-reference-links` — `26b27b484a549430a2379c5678ef32985495f288`

### 43. Operat i weryfikacja zachowanych wyników

- `q-wd-operat-order-content-binding` — `999065533d13ee2824366ce67d39f8b6a1c05e8d`
- `q-wd-operat-public-output-pair-commit` — `13adf22b7f3a84497022d7ea06bb374c8274ffbc`
- `q-wd-operat-public-output-verify` — `3f18b443c0cd3ee72e438ee083d70b5bbfb90fdd`
- `q-wd-operat-vision-apply-receipt` — `9bdfbf2a83e5e64d3239907690af2f37ab81a850`

### 44. Ustawienia konta, prywatność i informacje zwrotne

- `q-wd-erasure-impact-retry` — `e03488dda753b41ac5ba59c82140cd4b0800e4d2`
- `q-wd-model-ceiling-save-feedback` — `ee0995e3f338dd813cd4cd65816e595224de16be`
- `q-wd-feedback-history-read` — `cc306bbdaced8d8feda663c31dadf120a099e137`
- `q-wd-storage-consent-revocation-receipt` — `e386d77b075b70ccb199a178e3c26667f1a78f97`
- `q-wd-goal-favorites-account-switch` — `762cc6c7460bdfecc488c8db8c5a938da1389c66`
- `q-wd-legal-document-read-retry` — `56530fb8a0963d2e692d46a9bb11acef9547674a`

### 45. Niezależne odczyty katalogu i pulpitu

- `q-wd-analyzer-catalog-retry` — `81385c624eb3bc4bd9ef422dd1823daa4a038056`
- `q-wd-sources-catalog-recovery` — `d994d681bb3d81ccd4141077f6ef79fe2f09ce18`
- `q-wd-dashboard-independent-panels` — `d092f63e21368082bfcc5de2f826973976b5ea2a`

### 46. Obsługa poleceń klawiaturą

- `q-wd-command-palette-keyboard` — `66d01b9d631bc61ce165093bada02410a45251de`

### 47. Ponowienie lokalnego odczytu Dryfu

- `q-wd-drift-offline-replay-retry` — `ee7b7da9226a1e913e6986629c474953cb6c68c4`

### 48. Opis projektu w pliku README

Przegląd pierwszej wersji wstrzymał zmianę, a poprawioną wersję dopuścił przegląd `3080bf97dd4e8a4f0f092c6e0e36ce04fc3e8ba0` dla bazy `baf50bb9c17c687daa3e3d106e59ef653a0ba079`. Przed prywatnym włączeniem sprawdzić różnicę między tamtą bazą a bazą tej gałęzi.

- `q-docs-watchdog-public-readme` — `e92c352e5bf33db7f715193c92be2609d0354701` (WITHHOLD, zastąpiony przez poprawkę)
- `q-docs-watchdog-public-readme-fix` — `b3642846e02494abffed61694193adc059373aa0` (ADMIT na bazie przeglądu)
