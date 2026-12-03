# WatchDog

WatchDog pomaga przejść od źródła danych do wyniku, który można sprawdzić. Zapisuje, skąd pochodzą dane, jak je przygotowano i jakiej metody użyto. Pierwsze zastosowanie to obserwowanie informacji o substancjach psychoaktywnych.

## Co już działa

- **Zbieranie danych.** Możesz wczytać dane z pliku, ustawić cykliczne pobieranie z obsługiwanych źródeł i porównać, co zmieniło się od poprzedniego odczytu.
- **Analiza.** Możesz oznaczyć braki w danych, sprawdzić metodę przed obliczeniami, zestawić ze sobą serie danych i obejrzeć wynik na wykresie lub mapie.
- **Badania.** Projekt przechowuje kolejne wersje pracy oraz odnośniki do źródeł. Wyniki można pobrać z informacjami potrzebnymi do sprawdzenia, z jakich danych powstały. Model językowy może zaproponować opis lub metodę. Liczby oblicza program.
- **Wspólna praca.** Możesz zaprosić inne osoby, przyznać im uprawnienia i korzystać z aplikacji po polsku lub angielsku. Karty z celami pomagają znaleźć potrzebną funkcję.

![Lista obserwowanych źródeł w WatchDog z informacjami o zmianach](docs/assets/source-watch-desktop.png)

WatchDog pokazuje, które źródła się zmieniły. [Zrzut aplikacji z danymi testowymi](docs/assets/README.md).

## Czego jeszcze brakuje

- Automatycznego powtórzenia całego badania z dowolnej publikacji. Program obsługuje wybrane porównania i metody.
- Obsługi przypadków pacjentów w gotowej usłudze. Przykłady kliniczne używają fikcyjnych danych. Skuteczność w pracy z pacjentami wymaga osobnego sprawdzenia.

## Jak spróbować na swoim komputerze

Zainstaluj Node.js 24. W katalogu projektu pobierz zależności i uruchom przykład obliczeń z pracy Jankowskiego i Hoffmanna z 2016 r. (JH16).

```bash
npm ci
npm run demo:jh16
```

Przykład odtwarza obliczenia na opublikowanych danych dołączonych do projektu. Zapisuje wyniki, wykresy i informacje o użytych plikach w katalogu `runs/`. Do uruchomienia przykładu po instalacji wystarczą pliki z repozytorium. Zebranie nowych danych i powtórzenie na nich badania to osobny krok.

Aby otworzyć aplikację w przeglądarce, uruchom `npm run dev` i wejdź na [localhost:3000](http://localhost:3000).

## Dokumentacja

- [Jak działa WatchDog](docs/OVERVIEW.md)
- [Co sprawdzono i gdzie są wyniki testów](docs/PROGRESS.md)
- [Spis instrukcji i opisów](docs/README.md)

## Licencja

Kod jest dostępny na warunkach licencji [PolyForm Noncommercial 1.0.0](LICENSE). Użycie komercyjne wymaga [odrębnej licencji pisemnej](COMMERCIAL_LICENSE.md).
