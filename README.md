# zdaze-napisy

Automatyczne napisy (po polsku) do filmów z lokalnych wiadomości w aplikacji Zdążę! / Moje Miasto.
Co godzinę GitHub Actions sprawdza kanały z `feeds.json`, a dla każdego nowego filmu robi napisy (OpenAI whisper-1)
i zapisuje je w `v/<hash>.json`. Aplikacja czyta `index.json` i pliki z `v/`.

Potrzebny sekret repozytorium: `OPENAI_API_KEY`. Ręczne uruchomienie: zakładka Actions > Napisy > Run workflow.
Nowy kanał z filmami: dopisz go do `feeds.json`.

## Poprawki
Whisper sometimes misspells local names. Add a line to `poprawki.txt` like `Okrzej => Okrzei`. The next hourly run fixes new and old captions (no extra cost).
