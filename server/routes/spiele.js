const express = require('express');
const { query, validationResult } = require('express-validator');
const { getDb } = require('../database');
const { TEAMS, titleBelongsToTeam } = require('../teams');
const { toOffsetIsoString } = require('../datetime');

const router = express.Router();

/** Longest allowed period per request — the scanner asks for 14 days. */
const MAX_DAYS = 92;
const DAY_MS = 24 * 60 * 60 * 1000;

const canonicalTeam = value =>
  TEAMS.find(t => t.toLowerCase() === String(value ?? '').toLowerCase());

/**
 * GET /api/spiele?team=Senioren&von=ISO&bis=ISO
 *
 * Öffentlicher, schreibgeschützter Spielplan: Heimspiele eines Teams mit Beginn
 * in [von, bis). Abnehmer ist der Scanner-Server am Einlass (Dauer- und
 * Spielerkarten gelten nur an Tagen mit Seniorenspiel).
 *
 * - Spiel = Termin aus Hallenplanung (external_uid), wie in trainingAusfall.js.
 * - Heimspiel = in_hall = 1; ganztägige Termine haben keinen Spielbeginn und
 *   fallen weg.
 * - Das Team kommt ausschließlich aus titleBelongsToTeam()/teamsFromTitle() —
 *   keine zweite Titel-Logik.
 * - Anmeldepflichtige Kategorien (login_required = 1) kommen nie heraus; der
 *   Endpunkt kennt keine Anmeldung.
 * - bewerteTrainings() betrifft nur Trainings, Spiele entfallen dadurch nie —
 *   hier daher nicht anzuwenden.
 */
router.get(
  '/',
  [
    query('team')
      .custom(value => !!canonicalTeam(value))
      .withMessage(`Unbekanntes Team (erlaubt: ${TEAMS.join(', ')})`),
    query('von').isISO8601().withMessage('Ungültiges Startdatum (von)'),
    query('bis').isISO8601().withMessage('Ungültiges Enddatum (bis)'),
    query('bis')
      .custom((bis, { req }) => Date.parse(bis) > Date.parse(req.query.von))
      .withMessage('bis muss nach von liegen'),
    query('bis')
      .custom((bis, { req }) => Date.parse(bis) - Date.parse(req.query.von) <= MAX_DAYS * DAY_MS)
      .withMessage(`Zeitraum darf höchstens ${MAX_DAYS} Tage umfassen`),
  ],
  (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ error: errors.array()[0].msg });
    }

    const team = canonicalTeam(req.query.team);
    // Gespeichert wird als UTC-ISO (toISOString) — der String-Vergleich in SQL
    // braucht die Grenzen im selben Format.
    const von = new Date(req.query.von).toISOString();
    const bis = new Date(req.query.bis).toISOString();

    const rows = getDb()
      .prepare(
        `SELECT e.title, e.start_time, e.end_time
         FROM events e
         JOIN categories c ON e.category_id = c.id
         WHERE e.external_uid IS NOT NULL AND e.external_uid != ''
           AND e.in_hall = 1 AND e.all_day = 0 AND c.login_required = 0
           AND e.start_time >= ? AND e.start_time < ?
         ORDER BY e.start_time ASC`
      )
      .all(von, bis);

    const spiele = rows
      .filter(row => titleBelongsToTeam(row.title, team))
      .map(row => ({
        beginn: toOffsetIsoString(new Date(row.start_time)),
        ende: toOffsetIsoString(new Date(row.end_time)),
        titel: row.title,
      }));

    // Kein eigenes Cache-Control: Die /api-Middleware in index.js setzt
    // no-store für alle API-Antworten, das gilt auch hier.
    res.json({ team, von, bis, spiele });
  }
);

module.exports = router;
