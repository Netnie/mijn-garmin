# Mijn Garmin

Persoonlijk dashboard. Elke 3 uur haalt GitHub Actions mijn Garmin-data op via de officiële Garmin Personal API, versleutelt die en zet ze op GitHub Pages.

## Veiligheid

- Geen Garmin-wachtwoord nodig, enkel een sleutel die alleen kan lezen en die je op elk moment kan intrekken.
- De sleutel en het dashboardwachtwoord staan als *secrets* in GitHub. Enkel de stap die Garmin leest krijgt ze te zien.
- De webpagina is publiek bereikbaar, maar de data is versleuteld (AES-256-GCM, sleutel via PBKDF2 met 1 miljoen rondes). Ontsleutelen gebeurt in de browser. Een sterk wachtwoord is dus belangrijk.
- Logboeken bevatten nooit waarden. Pakketten staan vast met controlesommen, acties op een exacte commit.
- Geen externe scripts, trackers of automatische updates van derden.

## Secrets

| Naam | Waarde |
|---|---|
| `GARMIN_PERSONAL_API_KEY` | sleutel van https://connect.garmin.com/app/settings/personalApiToken |
| `DASHBOARD_PASSWORD` | zelfgekozen, minstens 16 tekens, nergens anders gebruikt |

## Onderhoud

- Sleutel verlopen: nieuwe maken in Garmin Connect en het secret vervangen.
- Nu bijwerken: *Actions > Dashboard bijwerken > Run workflow*.
- GitHub pauzeert de planning na 60 dagen zonder activiteit in de repo. Klik dan op *Enable workflow*.
- Alles stoppen: sleutel verwijderen in Garmin Connect, daarna deze repo verwijderen.

De herstelscore is een eenvoudige vergelijking met je eigen normale waarden, geen medisch advies.
