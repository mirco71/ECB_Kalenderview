# Plan: Öffentlicher Spielplan-Endpunkt `GET /api/spiele` (Paket K4)

## Problem

Der Scanner-Server (Repo `ECB_Mitgliedsausweis_Scanner`, `src/scanner/spielplan.py`)
lässt Dauer- und Spielerkarten nur an Tagen mit Seniorenspiel ein (ab 90 min vor
Spielbeginn bis Tagesende). Heute liest er dafür `/feeds/halle.ics` und erkennt
Spiel und Team selbst (UID ohne `kv-`, Regex `\bSenioren`). Die Team-Erkennung
aus dem Titel soll nur an einer Stelle leben: `teamsFromTitle()` in `server/teams.js`.

## Schnittstelle

`GET /api/spiele?team=Senioren&von=ISO&bis=ISO` — öffentlich, schreibgeschützt.

- **Spiel** = Termin mit `external_uid` (aus Hallenplanung), `in_hall = 1`
  (Heimspiel), nicht ganztägig (ein Spiel ohne Uhrzeit taugt nicht für das
  Einlassfenster).
- **Team** über `titleBelongsToTeam()` (nutzt `teamsFromTitle()`), keine eigene Regex.
- Termine aus Kategorien mit `login_required = 1` kommen nie heraus, auch nicht
  mit Token (Endpunkt hat keine Anmeldung).
- Zeitraum: Spiele mit **Beginn** in `[von, bis)` — wie `SpielQuelle.hole_spiele`.
- Antwort: `{ team, von, bis, spiele: [{ beginn, ende, titel }] }`, nach Beginn sortiert.
  `beginn`/`ende` als ISO 8601 mit Berliner Offset, z. B. `2026-11-28T19:30:00+01:00`
  — eindeutig als Zeitpunkt und zugleich als Berliner Wandzeit lesbar.
- Kein eigenes `Cache-Control`: Es gilt `no-store` aus der /api-Middleware
  (Security-Fixes Oktober 2026, F5). Der Scanner ruft serverseitig ab und hält den
  letzten Stand selbst vor, ein HTTP-Cache bringt ihm nichts.
- Trainingsausfall (`bewerteTrainings`) betrifft nur Trainings, nicht Spiele —
  hier nicht anzuwenden.

## Validierung (express-validator, `400 { error }`)

- `team` Pflicht, muss in `TEAMS` stehen (Groß-/Kleinschreibung egal).
- `von`, `bis` Pflicht, ISO 8601; `bis > von`; Spanne höchstens 92 Tage.

## Kriterien → Tests (`tests/spiele.test.js`)

1. Senioren-Heimspiel im Zeitraum kommt mit `beginn`, `ende`, `titel`; Zeiten mit Offset und zeitgleich zum gespeicherten Wert.
2. Auswärtsspiel (`in_hall = 0`), Training (ohne `external_uid`), Spiel eines anderen Teams und Spiel in `login_required`-Kategorie kommen nicht.
3. Zeitraum: Beginn vor `von` oder ab `bis` fällt weg; Sortierung nach Beginn.
4. Unbekanntes Team, fehlender/ungültiger Zeitraum, `bis <= von`, Spanne > 92 Tage → 400.
5. Team-Parameter ohne Rücksicht auf Groß-/Kleinschreibung (`senioren`).

## Änderungen pro Datei

- `server/datetime.js`: Helfer `toOffsetIsoString(date)` (lokale Zeit + Offset).
- `server/routes/spiele.js` (neu), eingehängt in `server/index.js` unter `/api/spiele`.
- `Docs/API.md`: Abschnitt „Spielplan für den Einlass“.
