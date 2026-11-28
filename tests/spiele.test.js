// vitest globals are enabled (globals: true in vitest.config.js) — no import needed.
//
// Öffentlicher Spielplan für den Einlass (Paket K4): Heimspiele eines Teams im
// Zeitraum. Abnehmer ist der Scanner-Server, der Dauer- und Spielerkarten nur an
// Tagen mit Seniorenspiel einlässt.
const http = require('http');

// Wie im Container (TZ=Europe/Berlin), damit die Offsets im Test feststehen.
process.env.TZ = 'Europe/Berlin';
process.env.DB_PATH = ':memory:';
process.env.JWT_SECRET = 'test-secret-key-spiele';
process.env.PORT = '0';

const KAT_OEFFENTLICH = 7;
const KAT_INTERN = 30; // login_required = 1

let server, baseUrl, db;

function get(urlPath) {
  return new Promise((resolve, reject) => {
    const r = http.request(
      { hostname: 'localhost', port: new URL(baseUrl).port, path: urlPath, method: 'GET' },
      (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch { /* kein JSON */ }
          resolve({ status: res.statusCode, headers: res.headers, body: json });
        });
      }
    );
    r.on('error', reject);
    r.end();
  });
}

function insertEvent({ title, start, end, inHall = 1, uid = null, category = KAT_OEFFENTLICH, allDay = 0 }) {
  db.prepare(
    `INSERT INTO events (title, start_time, end_time, category_id, all_day, in_hall, external_uid, source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(title, start, end, category, allDay, inHall, uid, uid ? 'hallenplanung' : null);
}

const VON = '2026-12-01T00:00:00+01:00';
const BIS = '2026-12-15T00:00:00+01:00';
const url = (params) => `/api/spiele?${new URLSearchParams(params).toString()}`;

describe('GET /api/spiele', () => {
  beforeAll(async () => {
    Object.keys(require.cache).forEach(key => {
      if (key.includes('server')) delete require.cache[key];
    });

    const { dbReady, getDb } = require('../server/database');
    await dbReady;
    db = getDb();
    db.prepare(
      'INSERT INTO categories (id, name, color_hex, color_bg, sort_order, login_required) VALUES (?, ?, ?, ?, ?, 1)'
    ).run(KAT_INTERN, 'Intern', '#333333', '#eeeeee', 99);

    const app = require('../server/index');
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        baseUrl = `http://localhost:${server.address().port}`;
        resolve();
      });
    });

    // Senioren-Heimspiele (gespeichert wie üblich als UTC-ISO).
    insertEvent({ title: 'Senioren Heimspiel gegen Neuss', uid: 'hp-sen-2',
      start: '2026-12-12T18:30:00.000Z', end: '2026-12-12T21:00:00.000Z' });
    insertEvent({ title: 'Senioren - EG Ratingen', uid: 'hp-sen-1',
      start: '2026-12-05T18:30:00.000Z', end: '2026-12-05T21:00:00.000Z' });
    // Nicht erwünscht:
    insertEvent({ title: 'Senioren Auswärtsspiel in Dinslaken', uid: 'hp-sen-ausw', inHall: 0,
      start: '2026-12-06T17:00:00.000Z', end: '2026-12-06T19:30:00.000Z' });
    insertEvent({ title: 'Senioren Training',
      start: '2026-12-03T19:00:00.000Z', end: '2026-12-03T20:30:00.000Z' });
    insertEvent({ title: 'U17 Heimspiel gegen Ratingen', uid: 'hp-u17-1',
      start: '2026-12-05T14:00:00.000Z', end: '2026-12-05T16:00:00.000Z' });
    insertEvent({ title: 'Senioren Freundschaftsspiel intern', uid: 'hp-sen-intern', category: KAT_INTERN,
      start: '2026-12-07T18:00:00.000Z', end: '2026-12-07T20:00:00.000Z' });
    insertEvent({ title: 'Senioren Turnier', uid: 'hp-sen-ganztag', allDay: 1,
      start: '2026-12-08T23:00:00.000Z', end: '2026-12-09T23:00:00.000Z' });
    // Außerhalb des Zeitraums (Beginn vor von bzw. genau bei bis).
    insertEvent({ title: 'Senioren - Vorher', uid: 'hp-sen-vorher',
      start: '2026-11-30T18:30:00.000Z', end: '2026-11-30T21:00:00.000Z' });
    insertEvent({ title: 'Senioren - Danach', uid: 'hp-sen-danach',
      start: '2026-12-14T23:00:00.000Z', end: '2026-12-15T01:00:00.000Z' });
    // Sommerzeit, für den Offset-Test.
    insertEvent({ title: 'Senioren Sommerspiel', uid: 'hp-sen-sommer',
      start: '2027-06-05T17:00:00.000Z', end: '2027-06-05T19:00:00.000Z' });
  });

  afterAll(() => { if (server) server.close(); });

  it('liefert die Senioren-Heimspiele im Zeitraum, sortiert nach Beginn', async () => {
    const res = await get(url({ team: 'Senioren', von: VON, bis: BIS }));

    expect(res.status).toBe(200);
    expect(res.body.team).toBe('Senioren');
    expect(res.body.spiele).toEqual([
      { beginn: '2026-12-05T19:30:00+01:00', ende: '2026-12-05T22:00:00+01:00', titel: 'Senioren - EG Ratingen' },
      { beginn: '2026-12-12T19:30:00+01:00', ende: '2026-12-12T22:00:00+01:00', titel: 'Senioren Heimspiel gegen Neuss' },
    ]);
  });

  it('folgt der /api-Regel no-store', async () => {
    const res = await get(url({ team: 'Senioren', von: VON, bis: BIS }));
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('gibt die Zeiten als eindeutige Zeitpunkte mit Berliner Offset aus', async () => {
    const res = await get(url({ team: 'Senioren', von: '2027-06-01T00:00:00Z', bis: '2027-06-10T00:00:00Z' }));

    expect(res.status).toBe(200);
    expect(res.body.spiele).toHaveLength(1);
    expect(res.body.spiele[0].beginn).toBe('2027-06-05T19:00:00+02:00');
    expect(Date.parse(res.body.spiele[0].beginn)).toBe(Date.parse('2027-06-05T17:00:00.000Z'));
  });

  it('lässt Auswärtsspiel, Training, andere Teams, interne und ganztägige Termine weg', async () => {
    const res = await get(url({ team: 'Senioren', von: VON, bis: BIS }));
    const titel = res.body.spiele.map(s => s.titel);

    expect(titel).not.toContain('Senioren Auswärtsspiel in Dinslaken');
    expect(titel).not.toContain('Senioren Training');
    expect(titel).not.toContain('U17 Heimspiel gegen Ratingen');
    expect(titel).not.toContain('Senioren Freundschaftsspiel intern');
    expect(titel).not.toContain('Senioren Turnier');
  });

  it('nimmt nur Spiele mit Beginn in [von, bis)', async () => {
    const res = await get(url({ team: 'Senioren', von: VON, bis: BIS }));
    const titel = res.body.spiele.map(s => s.titel);

    expect(titel).not.toContain('Senioren - Vorher');
    expect(titel).not.toContain('Senioren - Danach');
  });

  it('wertet das Team über teamsFromTitle aus — auch für andere Teams', async () => {
    const res = await get(url({ team: 'u17', von: VON, bis: BIS }));

    expect(res.status).toBe(200);
    expect(res.body.team).toBe('U17');
    expect(res.body.spiele.map(s => s.titel)).toEqual(['U17 Heimspiel gegen Ratingen']);
  });

  it('akzeptiert das Team ohne Rücksicht auf Groß-/Kleinschreibung', async () => {
    const res = await get(url({ team: 'senioren', von: VON, bis: BIS }));

    expect(res.status).toBe(200);
    expect(res.body.team).toBe('Senioren');
    expect(res.body.spiele).toHaveLength(2);
  });

  describe('Validierung', () => {
    const faelle = [
      ['unbekanntes Team', { team: 'Herren', von: VON, bis: BIS }],
      ['fehlendes Team', { von: VON, bis: BIS }],
      ['fehlendes von', { team: 'Senioren', bis: BIS }],
      ['ungültiges bis', { team: 'Senioren', von: VON, bis: 'morgen' }],
      ['bis vor von', { team: 'Senioren', von: BIS, bis: VON }],
      ['bis gleich von', { team: 'Senioren', von: VON, bis: VON }],
      ['Zeitraum über 92 Tage', { team: 'Senioren', von: '2026-01-01T00:00:00Z', bis: '2026-04-04T00:00:00Z' }],
    ];

    for (const [name, params] of faelle) {
      it(`antwortet bei ${name} mit 400`, async () => {
        const res = await get(url(params));
        expect(res.status).toBe(400);
        expect(typeof res.body.error).toBe('string');
      });
    }

    it('lässt genau 92 Tage zu', async () => {
      const res = await get(url({ team: 'Senioren', von: '2026-01-01T00:00:00Z', bis: '2026-04-03T00:00:00Z' }));
      expect(res.status).toBe(200);
    });
  });
});
