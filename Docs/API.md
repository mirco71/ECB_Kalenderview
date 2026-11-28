# API-Referenz

Basis: same-origin, kein `/api`-Prefix-Wechsel nötig. Auth via `Authorization: Bearer <jwt>`.
JWT läuft nach 8h ab (`server/routes/auth.js`). Er wird als HttpOnly-Cookie `ecb_session` (SameSite=Strict, `Secure` gemäß `SECURE_TRANSPORT`) ausgeliefert; alternativ gilt `Authorization: Bearer`. Cookie-Sitzungen müssen bei schreibenden Anfragen einen passenden `Origin` (oder `Sec-Fetch-Site: same-origin`) mitsenden, sonst `403`.

**Feld-Konvention**: `/api/events` und `/api/stats` antworten mit deutschen Feldnamen
(`termine`, `titel`, `start`, `ende`, `farbe`, …) — historisch aus der
Google-Apps-Script-Vorgängerversion übernommen, damit das Frontend kompatibel blieb.
Alle anderen Endpunkte (`users`, `categories` außer Response-Shape, `auth`) nutzen
die englischen DB-Spaltennamen direkt.

## Rollen und Kategorie-Kennzeichen

| Rolle | Rechte |
|---|---|
| `admin` | alles, inklusive Benutzer- und Kategorienverwaltung |
| `editor` | Termine und Serien aller Kategorien anlegen, bearbeiten, löschen |
| `eismeister` | dasselbe, aber **nur** in Kategorien mit `eismeister_managed = 1` |

Zwei Kennzeichen an der Kategorie steuern das (siehe [DATABASE.md](DATABASE.md)):
`login_required` blendet Termine für nicht angemeldete Abrufer aus,
`eismeister_managed` gibt die Kategorie für die Eismeister-Rolle frei. Beide sind
unabhängig voneinander schaltbar.

Verstößt eine Anfrage gegen die Kategorie-Beschränkung, antwortet die API mit
`403 { error: 'Für diese Kategorie fehlt die Berechtigung' }`. Bei `PUT` werden
alte **und** neue Kategorie geprüft — sonst könnte ein Eismeister Termine in
seine Kategorie hinein oder aus ihr heraus verschieben.

## Public (kein Auth)

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET | `/api/events?start=ISO&end=ISO[&include_extern=1]` | Termine im Zeitraum (überlappend). Standardmäßig **nur Termine, die die Halle belegen** (`in_hall = 1`) — Auswärtsspiele finden woanders statt. `include_extern=1` liefert auch sie; die Admin-Terminliste nutzt das, die Kalenderansicht nicht. Response: `{ erfolg, kalenderName, termine[], startStunde, endStunde }` |
| GET | `/api/events/:id` | Einzelner Termin. Ein Termin aus einer Kategorie mit `login_required = 1` liefert ohne Anmeldung `404` |
| GET | `/api/categories` | Alle Kategorien, sortiert nach `sort_order`; ohne Anmeldung ohne die mit `login_required = 1` |
| GET | `/api/config` | `{ calendarName, startHour, endHour }` |
| GET | `/api/spiele?team=Senioren&von=ISO&bis=ISO` | Heimspiele eines Teams, siehe [Spielplan für den Einlass](#spielplan-für-den-einlass) |

`/api/events`, `/api/events/:id` und `/api/categories` laufen über `optionalAuth` (`server/middleware/auth.js`):
kommt ein gültiges Token mit, wird es ausgewertet, andernfalls antworten sie wie
für einen anonymen Abrufer — **nie** mit 401. Ein ungültiges oder abgelaufenes
Token wird wie „nicht angemeldet" behandelt.

### Spielplan für den Einlass

`GET /api/spiele?team=Senioren&von=ISO&bis=ISO` — öffentlich, schreibgeschützt,
ohne Anmeldung (kein `optionalAuth`). Abnehmer ist der Scanner-Server am Einlass:
Dauer- und Spielerkarten gelten nur an Tagen mit Seniorenspiel.

- **Spiel** = Termin aus Hallenplanung (`external_uid` gesetzt), **Heimspiel** =
  `in_hall = 1`. Ganztägige Termine fallen weg (kein Spielbeginn).
- **Team** über `titleBelongsToTeam()` / `teamsFromTitle()` aus `server/teams.js` —
  dieselbe Zuordnung wie Feeds und Abrechnung.
- Kategorien mit `login_required = 1` kommen **nie** heraus.
- Zeitraum: Spiele mit **Beginn** in `[von, bis)`.
- Validierung (`400 { error }`): `team` muss ein bekanntes Team sein
  (Groß-/Kleinschreibung egal), `von`/`bis` Pflicht und ISO 8601, `bis > von`,
  höchstens 92 Tage.

Response (`Cache-Control: no-store` wie alle `/api`-Antworten):

```json
{
  "team": "Senioren",
  "von": "2026-11-30T23:00:00.000Z",
  "bis": "2026-12-14T23:00:00.000Z",
  "spiele": [
    { "beginn": "2026-12-05T19:30:00+01:00", "ende": "2026-12-05T22:00:00+01:00", "titel": "Senioren - EG Ratingen" }
  ]
}
```

`beginn`/`ende` stehen in Berliner Wandzeit **mit Offset** (`+01:00` / `+02:00`):
eindeutig als Zeitpunkt und zugleich als Berliner Kalendertag lesbar. `team` ist
das kanonische Kürzel, `von`/`bis` die normalisierten Grenzen in UTC.

## Authenticated (JWT, `requireAuth`)

| Methode | Pfad | Beschreibung |
|---|---|---|
| POST | `/api/auth/login` | `{ username, password }` → `{ user }`, Token als Cookie `ecb_session`. Rate-limited (20/15min). |
| POST | `/api/auth/logout` | Beendet die Sitzung: zählt `users.token_version` hoch (alle Token des Benutzers werden ungültig), löscht das Cookie → `{ erfolg: true }` |
| GET | `/api/auth/me` | Aktueller User aus Token |
| PUT | `/api/auth/password` | Eigenes Passwort ändern, alle Rollen. `{ current_password, new_password }` (min. 6 Zeichen). Falsches aktuelles Passwort → `401`. Liegt hinter dem Login-Rate-Limiter. Beendet alle anderen Sitzungen (`token_version`), die aktuelle bekommt ein neues Cookie |
| POST | `/api/events` | Einzeltermin erstellen (kein Serien-Parameter — dafür `/api/events/series`) |
| PUT | `/api/events/:id` | Termin aktualisieren (Partial Update, betrifft nur diesen einen Termin, auch bei Serien) |
| DELETE | `/api/events/:id` | Einzelnen Termin löschen — bei einem Serientermin bleibt die Serie bestehen |
| POST | `/api/events/bulk-delete[?dry_run=true]` | **Nur Admin.** Alle Termine der gewählten Kategorien löschen, die im Zeitraum beginnen. Details siehe unten |
| GET | `/api/stats?start=ISO&end=ISO&category_ids=5,7,8[&group_by_team=1]` | Abrechnung: Anzahl + Gesamtdauer je Kategorie im Zeitraum, optional nach Titel aufgeschlüsselt (siehe `group_by_title` in [DATABASE.md](DATABASE.md)). Zählt **ausschließlich** Termine mit `in_hall = 1` — Auswärtsspiele belegen keine Eiszeit in Solingen und dürfen die Abrechnung nicht erhöhen. Response: `{ erfolg, zeitraum, termineGesamt, gruppen[], gesamt }`, mit `group_by_team=1` zusätzlich `teams[]` und `teamsHinweis` |

### Training entfällt an Spieltagen

Hat eine Mannschaft an einem lokalen Kalendertag ein Spiel (Heim- oder
Auswärtsspiel, Uhrzeit egal), findet ihr Training an diesem Tag nicht statt.
Berechnet wird das **beim Lesen** in `server/trainingAusfall.js`, gespeichert
bleibt das Training — nach einer Spielverlegung taucht es von selbst wieder auf.

- **Spiel** = Termin mit `external_uid` (aus Hallenplanung), **Training** = kein Spiel und „Training" im Titel, Mannschaften über `teamsFromTitle()`
- Gemeinsames Training („U13/15 Training"): entfällt nur für die spielende Mannschaft; erst wenn alle spielen, entfällt es komplett
- Untermannschaften werden nicht unterschieden: U11a und U11b trainieren nur gemeinsam, ein Spiel einer der beiden streicht das gemeinsame Training
- Die Bridge liest die Team-Feeds und löscht im Google-Kalender, was dort fehlt: Ein entfallenes Training wird nicht übertragen bzw. beim nächsten Lauf entfernt

| Stelle | Wirkung |
|---|---|
| `GET /api/events` (Hallenansicht) | komplett entfallene Trainings fehlen |
| `GET /api/events?include_extern=1` (Admin-Liste) und Serienansicht | Training bleibt, mit `entfaelltWegenSpiel` (alle spielen) und `entfaelltFuer` (Liste der spielenden Mannschaften) |
| `/feeds/halle.ics` | komplett entfallene Trainings fehlen |
| `/feeds/<Team>.ics` | Training fehlt, wenn diese Mannschaft spielt — die Bridge überträgt das in die Google-Kalender |
| `GET /api/stats` | komplett entfallene Trainings werden nicht abgerechnet; Team-Aufschlüsselung zählt nur, wer trainiert |

### Termine im Zeitraum löschen

`POST /api/events/bulk-delete` mit `{ date_from, date_to, category_ids: [...] }`,
Datumsangaben als `YYYY-MM-DD`. Erfasst werden Termine, deren **Beginn** auf einen
lokalen Kalendertag im Zeitraum fällt, erster und letzter Tag inklusive — dieselbe
Abgrenzung wie im Abgleich mit Hallenplanung.

`dry_run=true` rechnet mit derselben Abfrage, schreibt aber nichts; die
Oberfläche zeigt damit die Vorschau. Antwort in beiden Fällen:
`{ erfolg, probelauf, zeitraum, anzahl, nachKategorie[], serienBetroffen,
serienEntfernt, ausHallenplanung, details[] }` (höchstens 50 Einzeleinträge).

Verhalten:
- **Serien**: Nur die Einzeltermine im Zeitraum werden gelöscht. Eine betroffene Serie verschwindet erst, wenn ihr kein Termin mehr bleibt
- **Spiele aus Hallenplanung** werden mitgelöscht und beim nächsten Veröffentlichen wieder angelegt
- **Google-Kalender**: Die Bridge gleicht mit Kalenderview ab, Gelöschtes verschwindet beim nächsten Lauf auch dort
- Gelöscht wird mit einem einzigen Befehl — der sql.js-Wrapper schreibt nach jedem Befehl die ganze Datenbankdatei neu

## Serientermine (JWT)

Eine Serie ist eine wöchentliche Wiederholung, definiert durch Wochentag,
Uhrzeit und Zeitraum. Sie besitzt einen eigenen Datensatz (`series`) und erzeugt
daraus die Einzeltermine in `events`, die über `series_id` darauf verweisen.

| Methode | Pfad | Beschreibung |
|---|---|---|
| POST | `/api/events/series` | Serie anlegen: `{ title, category_id, weekday (0=So..6=Sa), time_from "18:00", time_to "20:00", date_from "2026-09-01", date_to "2026-12-15", description?, location? }` → legt Serie + alle Termine an. `date_from`/`date_to` werden auf den ersten bzw. letzten tatsächlichen Termin normalisiert. Max. 200 Termine. |
| GET | `/api/events/series/:seriesId` | Serie + alle Termine (unabhängig vom Datumsfilter). Jeder Termin trägt `abweichend: true`, wenn seine Uhrzeit von der Serien-Definition abweicht. |
| PUT | `/api/events/series/:seriesId` | Titel/Kategorie/Beschreibung/Ort gelten immer für alle Termine. `time_from`/`time_to` nur bei Angabe — sie überschreiben dann **auch abweichend geänderte Einzeltermine**. |
| DELETE | `/api/events/series/:seriesId` | Serie und alle zugehörigen Termine löschen |

Einzelne Termine einer Serie werden über die normalen Event-Endpunkte geändert
oder gelöscht (`PUT`/`DELETE /api/events/:id`); sie behalten dabei ihre `series_id`.

`GET /api/events` liefert bei Serienterminen zusätzlich ein `serie`-Objekt mit
`{ wochentag, zeitVon, zeitBis, datumVon, datumBis, anzahl }` mit, damit die
Admin-Liste eine Serie ohne Zusatz-Request zu einer Zeile zusammenfassen kann.

### Warnung vor Überschneidungen

Jede Antwort enthält `ueberschneidungen` mit `{ anzahl, minuten, faelle[], weitere, text }`.
Gemeldet werden Termine der ausgewählten Kategorien, die sich zeitlich
überlagern — sie zählen doppelt, obwohl die Halle nur einmal belegt war.
Häufigste Ursache sind parallele Trainings, die nach dem Grundstock aus
Hallenplanung noch nicht zu einem Termin zusammengeführt wurden (siehe
„Gemeinsame Trainings" in [DATABASE.md](DATABASE.md)).

`minuten` beziffert, um wie viel die Gesamtsumme dadurch zu hoch liegt.
Termine, die sich nur berühren (einer endet 18:00, der nächste beginnt 18:00),
gelten nicht als Überschneidung. `faelle` ist auf 20 Einträge begrenzt, `weitere`
nennt den Rest. Ohne Überschneidungen ist `anzahl` 0 und `text` `null`.

### Aufschlüsselung nach Team

`group_by_team=1` ergänzt die Antwort um `teams[]` mit `{ team, anzahl, dauerMinuten }`.
Die Zuordnung wird aus dem Termin-Titel abgeleitet (`server/teams.js`, Details in
[DATABASE.md](DATABASE.md)), nicht aus einer Spalte.

Ein kombiniertes Training wie „U13/15" belegt die Halle **einmal**, erscheint in
der Aufschlüsselung aber unter **beiden** Teams. Die Summe der Team-Zeilen kann
deshalb größer sein als `gesamt.dauerMinuten`. `teamsHinweis` enthält dazu
`mehrfachZugeordnet` (Anzahl solcher Termine) und einen fertigen Hinweistext für
die Anzeige — ohne den wirkt die Auswertung fehlerhaft.

## iCalendar-Feeds (kein Auth)

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET | `/feeds/halle.ics` | Alles, was die Halle belegt (`in_hall = 1`) |
| GET | `/feeds/<Team>.ics` | Alle Termine eines Teams, **inklusive Auswärtsspiele**. Groß-/Kleinschreibung egal |
| GET | `/feeds/` | Übersicht aller Feeds mit ihren URLs |

Ohne `/api`-Präfix, weil die URL in Kalender-Apps von Hand eingetragen wird.
Öffentlich wie die Kalenderansicht: Wer den Kalender sehen darf, darf ihn auch
abonnieren.

**Anmeldepflichtige Kategorien bleiben draußen.** `loadEvents()` in
`server/routes/feeds.js` filtert `login_required = 1` grundsätzlich weg — für
alle Feeds an einer Stelle. Feeds werden von Kalender-Apps ohne Anmeldung
abgerufen; wer die URL kennt, käme sonst an interne Termine. Wer solche Termine
abonnierbar machen will, braucht einen eigenen, tokengeschützten Feed — den gibt
es bewusst noch nicht.

**Team-Feed gegen Hallen-Feed.** Der Hallen-Feed zeigt die Belegung und lässt
Auswärtsspiele weg. Der Team-Feed zeigt die Termine einer Mannschaft und nimmt
Auswärtsspiele mit — sie belegen die Halle nicht, sind für die Eltern aber
genauso Termine. Ein gemeinsames Training heißt im Hallen-Feed weiter
`U13/15 Training`, im U13-Feed dagegen `U13 Training` (siehe `titleForTeam` in
[DATABASE.md](DATABASE.md)).

**Format.** Erzeugt ohne Bibliothek in `server/routes/feeds.js`; die drei
Regeln, an denen Kalender-Apps stillschweigend scheitern, stehen dort als
Hilfsfunktionen:

- **CRLF** als Zeilenende
- **Faltung bei 75 Oktetten**, Folgezeilen mit führendem Leerzeichen. Gezählt
  werden Bytes — Umlaute belegen in UTF-8 zwei
- **Escaping** von `\`, `;`, `,` und Zeilenumbrüchen in Textwerten

Dazu ein `VTIMEZONE`-Block für `Europe/Berlin`, damit die Termine auch über den
Sommer-/Winterzeit-Wechsel richtig liegen, und `DTSTART;TZID=Europe/Berlin`
statt UTC. Ganztägige Termine als `DTSTART;VALUE=DATE`.

**UID**: der Fremdschlüssel aus Hallenplanung, sonst `kv-<id>`. Dadurch erkennen
Abonnenten eine Verschiebung als Änderung und nicht als neuen Termin.

**Umfang**: Termine ab einem Jahr in der Vergangenheit, ohne Ende nach vorn.
`Cache-Control: max-age=300` — der Feed wird von vielen Geräten abgerufen, soll
nach einer Absage aber nicht lange veraltet ausgeliefert werden.

## Abgleich mit Hallenplanung (Sync-Token oder JWT)

| Methode | Pfad | Beschreibung |
|---|---|---|
| POST | `/api/sync/calendar[?dry_run=true][&force=true]` | Gleicht die **Spiele** aus Hallenplanung gegen den Bestand ab: neue anlegen, geänderte aktualisieren, im Zeitraum fehlende löschen |
| POST | `/api/sync/training[?dry_run=true]` | **Einmalige** Grundstock-Übertragung der Trainingszeiten als Serien. Ein zweiter Aufruf wird mit `409` abgelehnt |
| GET | `/api/sync/status` | Letzter ausgeführter Abgleich: Zeitpunkt, Rechner (Token-Bezeichnung), Benutzer und Zahlen. Hallenplanung zeigt das vor dem Veröffentlichen an |

### Anmeldung: Sync-Token

Diese drei Endpunkte akzeptieren neben dem normalen Anmelde-Token auch ein
**Sync-Token** (`Authorization: Bearer ecbsync_…`), siehe `middleware/syncAuth.js`.
Grund: Das Anmelde-Token läuft nach 24 Stunden ab und müsste sonst täglich von
Hand nachgeholt werden.

Ein Sync-Token gehört zu einem **Rechner**, nicht zu einer Person. Es läuft nicht
ab, ist einzeln widerrufbar und gilt **ausschließlich hier** — überall sonst
greift `requireAuth`, das den Wert nicht als JWT verifizieren kann und mit `401`
ablehnt. Termine, die über ein Sync-Token entstehen, laufen auf dem Konto, das
das Token erzeugt hat.

### Notbremse gegen veralteten Datenstand

Hallenplanung läuft auf mehreren Rechnern mit je eigener Datenbank, und der
Abgleich gleicht einen Sollzustand ab — wer zuletzt veröffentlicht, gewinnt.
Damit ein Push aus einem alten Stand nicht still Spiele löscht, bricht
`POST /api/sync/calendar` mit `409` ab, wenn er **mehr als 10** Termine **und
mehr als ein Viertel** des Bestands löschen würde. Beide Schwellen zusammen:
Ohne die absolute Grenze schlüge die Bremse bei kleinen Beständen ständig an,
ohne den Anteil bliebe sie bei großen Saisons wirkungslos.

Die Antwort nennt `bestaetigung_noetig`, die geplante Löschzahl und den Bestand.
Ist die Zahl richtig (Saisonende), wiederholt man den Aufruf mit `?force=true`.
Der Probelauf rechnet immer durch, er schreibt ja nichts.

### Token-Verwaltung (nur Admin)

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET | `/api/sync-tokens` | Liste: Bezeichnung, Präfix, Ersteller, erstellt am, zuletzt benutzt — **nie** der Klartext |
| POST | `/api/sync-tokens` | `{ label }` → erzeugt ein Token. Der Klartext steht **nur in dieser Antwort** |
| DELETE | `/api/sync-tokens/:id` | Widerruft das Token. Einträge im Abgleich-Protokoll bleiben erhalten |

**Nutzlast** im Format `ecb-calendar` (erzeugt von `export/calendar_model.py` in
Hallenplanung):

```json
{
  "format": "ecb-calendar",
  "format_version": 1,
  "timezone": "Europe/Berlin",
  "season": { "name": "2026/27", "date_from": "2026-09-01", "date_to": "2027-03-31" },
  "events": [
    { "uid": "hp-…", "kind": "heimspiel", "title": "U17 Heimspiel gegen Ratingen",
      "date": "2026-10-03", "start": "18:15", "end": "20:30", "all_day": false,
      "location": "Solingen", "occupies_hall": true }
  ],
  "training": []
}
```

Optional `category` (Name, Vorgabe `ECB`) für die Kategorie der angelegten Termine.

**Was angefasst wird:** ausschließlich Zeilen mit `source = 'hallenplanung'`,
deren `start_time` im gelieferten Zeitraum liegt. Von Hand angelegte Termine und
die Trainings-Serien bleiben unberührt — das ist die zentrale Zusicherung und
durch Tests abgesichert.

**Was übersprungen wird:** Einträge mit `kind = "blocker"`. Sie reisen in der
Nutzlast mit, damit Hallenplanung nicht entscheiden muss, wer sie braucht.

**Zeiten** kommen als lokale Wandzeit plus `timezone` und werden hier nach UTC
umgerechnet (`localDateTime()` aus `server/datetime.js`). Ganztägige Termine
laufen von Mitternacht bis Mitternacht des Folgetags.

**`dry_run=true`** rechnet denselben Abgleich durch, schreibt aber nichts. Die
Vorschau in Hallenplanung ist damit derselbe Endpunkt in einem anderen Modus —
es gibt keinen zweiten Codepfad, der auseinanderlaufen könnte.

**Antwort**: `{ erfolg, probelauf, zeitraum, angelegt, geaendert, geloescht,
unveraendert, details }`. `details` enthält je Rubrik bis zu 50 Einzelposten mit
Titel und Startzeit für die Anzeige im Vorschau-Dialog.

Statuscodes: `400` bei fremdem `format`, nicht unterstützter `format_version`,
doppelten `uid`s oder unbekannter Kategorie.

### Trainings-Grundstock — genau einmal je Saison

`POST /api/sync/training` legt je Eintrag in `training[]` eine Serie an. Jeder
Eintrag: `{ title, weekday (0=So..6=Sa), time_from, time_to, date_from, date_to,
closures[] }`. Tage in `closures` (Hallenschließungen) werden **vor** dem
Anlegen aussortiert, damit der Termin gar nicht erst entsteht.

Serie und Termine bekommen `source = 'hallenplanung-training'` — bewusst
verschieden von `'hallenplanung'`, damit der Spiele-Abgleich sie nie anfasst.
Eine `external_uid` bekommen sie **nicht**: Trainings werden nach der
Übertragung nie wieder abgeglichen.

**Ein zweiter Aufruf wird mit `409` abgelehnt**, statt zu ersetzen. Nach dem
Grundstock gehören die Trainings Kalenderview; ein Ersetzen würde jede dort
gepflegte Absage und Verschiebung vernichten — und die zu schützen ist der Zweck
der ganzen Aufteilung. Die Antwort enthält dann `vorhanden[]` mit den bereits
angelegten Serien. Kommt später ein Team dazu, wird dessen Serie von Hand
angelegt.

**Antwort**: `{ erfolg, probelauf, serien, termine, wegenSchliessung, details[] }`.

## Admin only (`requireAuth` + `requireAdmin`)

| Methode | Pfad | Beschreibung |
|---|---|---|
| GET/POST/PUT/DELETE | `/api/users` bzw. `/api/users/:id` | Nutzerverwaltung. Self-Delete blockiert. Passwort optional bei PUT (nur bei Angabe neu gehasht). |
| POST/PUT/DELETE | `/api/categories` bzw. `/api/categories/:id` | Kategorien anlegen/ändern/löschen. DELETE schlägt fehl (409), wenn noch Termine die Kategorie referenzieren. |
| GET | `/api/audit` | Änderungsprotokoll, neueste zuerst (siehe unten) |

### Änderungsprotokoll

`GET /api/audit?art=&user_id=&from=&to=&q=&limit=&offset=`, alle Parameter optional:

| Parameter | Bedeutung |
|---|---|
| `art` | `alle` (**Default**), `aenderungen` (alles außer Anmeldungen), `termine`, `kategorien`, `benutzer`, `sync`, `anmeldungen`, `fehlanmeldungen` |
| `user_id` | nur Einträge dieses Benutzers |
| `from` / `to` | `YYYY-MM-DD`, lokale Kalendertage, beide inklusive |
| `q` | Freitext in Beschreibung und Benutzername, `%`/`_` wörtlich, max. 100 Zeichen |
| `limit` / `offset` | Paging, `limit` 1–200, Default 50 |

**Antwort**: `{ erfolg, gesamt, eintraege: [{ id, zeitpunkt (ISO, UTC), benutzerId, benutzer, aktion, bereich, objektId, zusammenfassung, details, ip }] }`.
`gesamt` zählt die gefilterte Menge. `details` enthält je nach Aktion `aenderungen`
(`{ Feld: [alt, neu] }`), `daten` (Schnappschuss), `liste`/`weitere` (Massenlöschung)
oder `listen` (Abgleich) — bereits lesbar aufbereitet (deutsche Feldnamen, lokale Zeit).

Geschrieben wird per `logAudit()` aus `server/audit.js` von jeder schreibenden
Route nach erfolgreicher Änderung — nicht bei Fehlern, 403/404 oder Probeläufen,
und nicht bei `PUT`, die nichts ändern. Ein Abgleich aus Hallenplanung ist **ein**
Sammeleintrag (Läufe ohne Änderung nur im `sync_log`). Anmeldungen werden
protokolliert, fehlgeschlagene mit versuchtem Namen und IP; vom `authLimiter`
abgewiesene Versuche (429) erreichen den Handler nicht und fluten das Log daher nicht.

## Validierungsmuster

Jede schreibende Route hat ein `express-validator`-Array vor dem Handler; der
Handler prüft `validationResult(req)` als erste Zeile und gibt bei Fehlern
`400 { error: <erste Fehlermeldung> }` zurück. Neue Endpunkte sollten diesem
Muster 1:1 folgen (siehe z. B. `server/routes/events.js` POST-Handler als Vorlage).

Statuscodes: `400` Validierung, `401` fehlende/ungültige Auth, `403` fehlende
Admin-Rolle, `404` nicht gefunden, `409` Konflikt (Duplicate-Name, Kategorie in
Benutzung), `500` unerwarteter Fehler (zentraler Error-Handler in `server/index.js`).
