// Phones and partners (build guide R3–R6), against TEST farms.
//   R3 a TEST herd's herd tests, matings and calvings come in from MINDA-style rows (column names
//      Pulse already recognises), with unknown cows and bad dates refused per row; loading the same
//      rows again adds nothing; another farm's cows are never matched.
//   R4 Farm Source-style daily supply rows: two collections on one day are added together, and a
//      second load replaces the day rather than doubling it; the weekly report reads them.
//   R6 a TEST spreading file covering half of a fertiliser record's paddocks is flagged with the
//      missed area; full cover isn't; driven lines need a spread width.
//   R5 Xero tokens are sealed; the sign-in state can't be forged; with Xero not set up, connect says
//      so; a stand-in for Xero's API checks the draft bill Pulse sends, and an expense isn't sent twice.
// TEST rows are removed at the end. Nothing is sent to Xero.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { autoMatch, importKind, parseDate } from '../../shared/partner-imports';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;

describe('partner file helpers', () => {
  it('reads NZ day-first dates, ISO dates and spreadsheet day numbers, and refuses impossible ones', () => {
    expect(parseDate('3/08/2026')).toBe('2026-08-03');
    expect(parseDate('03-08-26')).toBe('2026-08-03');
    expect(parseDate('2026-08-03')).toBe('2026-08-03');
    expect(parseDate('3 Aug 2026')).toBe('2026-08-03');
    expect(parseDate(46237)).toBe('2026-08-03');
    expect(parseDate('31/02/2026')).toBeNull();
    expect(parseDate('soon')).toBeNull();
  });

  it('matches the MINDA column names Pulse already recognises', () => {
    const m = autoMatch(importKind('minda-herd-tests')!, ['Animal-Management Number', 'Herd Test Results-Date', 'Herd Test Results-Milk Solids (kg)', 'Herd Test Results-SCC (000)', 'Other']);
    expect(m).toEqual({ animal: 'Animal-Management Number', testDate: 'Herd Test Results-Date', milkSolidsKg: 'Herd Test Results-Milk Solids (kg)', scc: 'Herd Test Results-SCC (000)' });
  });
});

describe.skipIf(!live)('phones and partners', { timeout: 120_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', worker = '', other = '', ownerId = '';
  let farmId = '', otherFarm = '';
  const stamp = Date.now();

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function member(farm: string, role: string, name: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const email = `test-r-${role}-${stamp}-${people.length}@example.test`;
    const id = (await one(sql`INSERT INTO users (name, email, password) VALUES (${name}, ${email}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return { id, token: generateToken({ userId: id, farmId: farm, role, name } as any) };
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json({ limit: '5mb' }));
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Partners Farm') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Partners Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    ({ token: owner, id: ownerId } = await member(farmId, 'owner', 'TEST Partners Owner'));
    ({ token: worker } = await member(farmId, 'worker', 'TEST Partners Worker'));
    ({ token: other } = await member(otherFarm, 'owner', 'TEST Partners Other'));
    for (const tag of ['201', '202', '203']) {
      await systemDb.execute(sql`INSERT INTO animals (farm_id, visual_id, sex, status) VALUES (${farmId}, ${tag}, 'female', 'active')`);
    }
    // The other farm has a cow numbered 204; it must never be matched from this farm
    await systemDb.execute(sql`INSERT INTO animals (farm_id, visual_id, sex, status) VALUES (${otherFarm}, '204', 'female', 'active')`);
  }, 120_000);

  afterAll(async () => {
    if (!systemDb || !farms.length) return;
    const tables = ((await systemDb.execute(sql`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'farm_id' AND table_name NOT IN ('farm_members', 'farms')`)) as any).rows.map((r: any) => r.table_name);
    for (const farm of farms) {
      for (let pass = 0; pass < 8; pass++) {
        const results = await Promise.allSettled(tables.map((t: string) =>
          systemDb.execute(sql`DELETE FROM ${sql.identifier(t)} WHERE farm_id = ${farm}`)));
        if (results.every(r => r.status === 'fulfilled')) break;
      }
      await systemDb.execute(sql`DELETE FROM farm_members WHERE farm_id = ${farm}`);
      await systemDb.execute(sql`DELETE FROM farms WHERE id = ${farm}`);
    }
    for (const id of people) {
      await systemDb.execute(sql`DELETE FROM notifications WHERE user_id = ${id}`).catch(() => {});
      await systemDb.execute(sql`DELETE FROM users WHERE id = ${id}`);
    }
  }, 120_000);

  it('R3: brings in herd tests, refuses bad rows, and adds nothing on a second load', async () => {
    const rows = [
      { animal: '201', testDate: '12/10/2026', milkLitres: '22.4', fatPercent: '5.1', proteinPercent: '4.0', milkSolidsKg: '2.05', scc: '85' },
      { animal: '0202', testDate: '12/10/2026', milkLitres: '18', milkSolidsKg: '1.7', scc: '410' },
      { animal: '999', testDate: '12/10/2026', milkSolidsKg: '1.9' },          // not on this farm
      { animal: '204', testDate: '12/10/2026', milkSolidsKg: '1.9' },          // the other farm's cow
      { animal: '203', testDate: '31/02/2026', milkSolidsKg: '1.9' },          // no such date
      { animal: '203', testDate: '12/10/2026', milkSolidsKg: 'lots' },         // not a number
    ];
    expect((await request(app).post('/api/partner-imports/minda-herd-tests/check').set(as(worker)).send({ rows })).status).toBe(403);
    const check = await request(app).post('/api/partner-imports/minda-herd-tests/check').set(as(owner)).send({ rows });
    expect(check.status).toBe(200);
    expect(check.body).toMatchObject({ rows: 6, ready: 2, skipped: 0, problemCount: 4 });
    expect(check.body.problems.map((p: any) => p.row)).toEqual([4, 5, 6, 7]);
    expect(check.body.problems[0].problems[0]).toMatch(/999 isn't in Pulse/);
    expect(check.body.problems[1].problems[0]).toMatch(/204 isn't in Pulse/);
    expect((await one(sql`SELECT count(*)::int AS n FROM herd_test_results WHERE farm_id = ${farmId}`)).n).toBe(0); // checking saves nothing

    const saved = await request(app).post('/api/partner-imports/minda-herd-tests').set(as(owner)).send({ rows });
    expect(saved.status).toBe(201);
    expect(saved.body.saved).toBe(2);
    const t = await one(sql`SELECT h.milk_solids_kg::float AS ms, h.scc, h.source FROM herd_test_results h JOIN animals a ON a.id = h.animal_id WHERE a.visual_id = '201' AND h.farm_id = ${farmId}`);
    expect(t).toMatchObject({ ms: 2.05, scc: 85, source: 'minda' });

    const again = await request(app).post('/api/partner-imports/minda-herd-tests').set(as(owner)).send({ rows });
    expect(again.body).toMatchObject({ saved: 0, skipped: 2 });
    expect((await one(sql`SELECT count(*)::int AS n FROM herd_test_results WHERE farm_id = ${farmId}`)).n).toBe(2);
  });

  it('R3: brings in matings and calvings with MINDA wording', async () => {
    const matings = [
      { animal: '201', matingDate: '2026-10-25', matingType: 'AI', sire: 'TEST-SIRE-1', pregnancy: 'Pregnant', dueDate: '2027-08-02' },
      { animal: '202', matingDate: '26/10/2026', matingType: 'Bull' },
      { animal: '203', matingDate: '27/10/2026', matingType: 'Teaser?' },
    ];
    const m = await request(app).post('/api/partner-imports/minda-matings').set(as(owner)).send({ rows: matings });
    expect(m.status).toBe(201);
    expect(m.body).toMatchObject({ saved: 2, problemCount: 1 });
    expect(m.body.problems[0].problems[0]).toMatch(/mating type "Teaser\?"/);
    const b = await one(sql`SELECT b.breeding_method AS method, b.pregnancy_result AS pd, b.expected_calving_date::text AS due, b.notes
      FROM breeding_records b JOIN animals a ON a.id = b.animal_id WHERE a.visual_id = '201' AND b.farm_id = ${farmId}`);
    expect(b).toMatchObject({ method: 'ai', pd: 'pregnant', due: '2027-08-02', notes: 'Sire: TEST-SIRE-1' });

    const c = await request(app).post('/api/partner-imports/minda-calvings').set(as(owner)).send({ rows: [
      { animal: '201', calvingDate: '2026-08-01', calfSex: 'F', assistance: 'Slight', calfFate: 'Kept', calfId: 'TEST-CALF-1' },
      { animal: '202', calvingDate: '2026-08-03', calfSex: 'M', assistance: 'None', calfFate: 'Born dead' },
    ] });
    expect(c.body.saved).toBe(2);
    const rows = ((await systemDb.execute(sql`SELECT calf_sex AS sex, assistance_required AS helped, stillborn, notes FROM calving_records WHERE farm_id = ${farmId} ORDER BY calving_date`)) as any).rows;
    expect(rows).toEqual([
      { sex: 'heifer', helped: true, stillborn: false, notes: 'Calf ID: TEST-CALF-1' },
      { sex: 'bull', helped: false, stillborn: true, notes: null },
    ]);
  });

  it('R4: adds up each day of milk supply and replaces a day loaded again', async () => {
    const rows = [
      { date: '01/11/2026', litres: '3,100', milkSolidsKg: '265.2', fatPercent: '4.9', proteinPercent: '3.9', scc: '150', grade: '' },
      { date: '01/11/2026', litres: '2,900', milkSolidsKg: '248.0', fatPercent: '5.1', proteinPercent: '4.0', scc: '170' },
      { date: '02/11/2026', litres: '6,050', milkSolidsKg: '515.1', grade: 'TEST grade note' },
      { date: '', litres: '10' },
    ];
    const first = await request(app).post('/api/partner-imports/farm-source-milk').set(as(owner)).send({ rows });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ rows: 4, ready: 2, saved: 2, skipped: 0, problemCount: 1 });
    const day1 = await one(sql`SELECT total_volume::float AS l, milk_solids_kg::float AS ms, average_fat::float AS fat, average_somatic_cell_count::float AS scc
      FROM milk_records WHERE farm_id = ${farmId} AND date = '2026-11-01'`);
    // Litre-weighted: fat (4.9*3100 + 5.1*2900) / 6000 = 4.997 -> 5.00; SCC 159,667 cells/ml
    expect(day1).toEqual({ l: 6000, ms: 513.2, fat: 5, scc: 159667 });

    const again = await request(app).post('/api/partner-imports/farm-source-milk').set(as(owner)).send({ rows: [{ date: '2026-11-02', litres: '6100', milkSolidsKg: '520' }] });
    expect(again.body).toMatchObject({ saved: 1, skipped: 1 });
    const days = ((await systemDb.execute(sql`SELECT date::text AS d, total_volume::float AS l FROM milk_records WHERE farm_id = ${farmId} ORDER BY date`)) as any).rows;
    expect(days).toEqual([{ d: '2026-11-01', l: 6000 }, { d: '2026-11-02', l: 6100 }]);

    // The other farm sees none of it
    const theirs = await request(app).post('/api/partner-imports/farm-source-milk/check').set(as(other)).send({ rows: [{ date: '2026-11-01', litres: '1' }] });
    expect(theirs.body.skipped).toBe(0);
  });

  it('R6: flags a record when the spreading file misses part of its paddocks', async () => {
    // Two TEST paddocks side by side, each about 175 m by 167 m
    const pdk: string[] = [];
    for (let i = 0; i < 2; i++) {
      const x0 = 175.40 + i * 0.002, y0 = -37.80;
      const wkt = `MULTIPOLYGON(((${x0} ${y0},${x0 + 0.002} ${y0},${x0 + 0.002} ${y0 - 0.0015},${x0} ${y0 - 0.0015},${x0} ${y0})))`;
      const id = (await one(sql`INSERT INTO pastures (farm_id, name, paddock_number, area, status) VALUES (${farmId}, ${`TEST S${i + 1}`}, ${i + 1}, 3, 'available') RETURNING id`)).id;
      await systemDb.execute(sql`INSERT INTO paddock_boundaries (farm_id, pasture_id, geom, area_ha, change_note, created_by)
        VALUES (${farmId}, ${id}, ST_GeogFromText(${`SRID=4326;${wkt}`}), 2.9, 'TEST', ${ownerId})`);
      pdk.push(id);
    }
    const rec = await request(app).post('/api/records').set(as(owner)).send({
      type: 'fertiliser', title: 'TEST urea', occurredAt: new Date(Date.now() - 86_400_000).toISOString(), pastureIds: pdk,
      details: { product: 'TEST urea', rate: 100, nPercent: 46 },
    });
    expect(rec.status).toBe(201);
    const recordId = rec.body.id ?? rec.body.record?.id;
    const list = await request(app).get('/api/spreading-proofs/records').set(as(owner));
    expect(list.body.map((r: any) => r.id)).toContain(recordId);

    // The file covers only the first paddock
    const half = { type: 'Polygon', coordinates: [[[175.40, -37.80], [175.402, -37.80], [175.402, -37.8015], [175.40, -37.8015], [175.40, -37.80]]] };
    expect((await request(app).post('/api/spreading-proofs').set(as(worker)).send({ recordId, source: 'tracmap', fileName: 'TEST.kml', shapes: [half] })).status).toBe(403);
    const p = await request(app).post('/api/spreading-proofs').set(as(owner)).send({ recordId, source: 'tracmap', fileName: 'TEST.kml', shapes: [half] });
    expect(p.status).toBe(201);
    expect(p.body.flagged).toBe(true);
    expect(p.body.missedHa).toBeGreaterThan(2.5);
    expect(p.body.missedHa / p.body.plannedHa).toBeCloseTo(0.5, 2);
    expect(p.body.missed.type).toMatch(/Polygon/);
    const flag = await one(sql`SELECT details->'spreadingProof'->>'flagged' AS f FROM farm_records WHERE id = ${recordId}`);
    expect(flag.f).toBe('true');

    // Driven lines need a width; 9 passes 24 m apart at 24 m wide cover both paddocks
    const lines = Array.from({ length: 9 }, (_, i) => {
      const y = -37.80 - 0.0001 - i * (0.0015 / 8.6);
      return { type: 'LineString', coordinates: [[175.3995, y], [175.4045, y]] };
    });
    const noWidth = await request(app).post('/api/spreading-proofs').set(as(owner)).send({ recordId, source: 'cdax', fileName: 'TEST.zip', shapes: lines });
    expect(noWidth.status).toBe(400);
    const full = await request(app).post('/api/spreading-proofs').set(as(owner)).send({ recordId, source: 'cdax', fileName: 'TEST.zip', shapes: lines, swathM: 24 });
    expect(full.status).toBe(201);
    expect(full.body.flagged).toBe(false);
    expect(full.body.outsideHa).toBeGreaterThan(0);
    const proofs = await request(app).get(`/api/spreading-proofs?recordId=${recordId}`).set(as(owner));
    expect(proofs.body).toHaveLength(2);
    expect(proofs.body[0].source).toBe('cdax');
    // Another farm can't check against this record
    expect((await request(app).post('/api/spreading-proofs').set(as(other)).send({ recordId, source: 'tracmap', fileName: 'x', shapes: [half] })).status).toBe(404);
  });

  it('R5: seals tokens, refuses a forged sign-in, and sends a draft bill once', async () => {
    const xero = await import('../../server/domain/xero');
    const sealed = xero.seal({ access_token: 'TEST-a', refresh_token: 'TEST-r', expires_at: 1 });
    expect(sealed).not.toContain('TEST-a');
    expect(xero.unseal<any>(sealed).refresh_token).toBe('TEST-r');

    const saved = { ...process.env };
    try {
      delete process.env.XERO_CLIENT_ID;
      const notSet = await request(app).get('/api/xero/connect').set(as(owner));
      expect(notSet.status).toBe(503);
      expect((await request(app).get('/api/xero/status').set(as(owner))).body).toMatchObject({ configured: false, connected: false });

      Object.assign(process.env, { XERO_CLIENT_ID: 'TEST-client', XERO_CLIENT_SECRET: 'TEST-secret', XERO_REDIRECT_URI: 'http://localhost:4000/api/xero/callback' });
      expect((await request(app).get('/api/xero/connect').set(as(worker))).status).toBe(403);
      const c = await request(app).get('/api/xero/connect').set(as(owner));
      const url = new URL(c.body.url);
      expect(url.origin + url.pathname).toBe('https://login.xero.com/identity/connect/authorize');
      expect(url.searchParams.get('scope')).toBe('offline_access accounting.invoices accounting.contacts accounting.settings.read');
      const state = url.searchParams.get('state')!;
      expect(xero.readState(state)).toEqual({ farmId, userId: ownerId });
      const [payload] = state.split('.');
      const forged = Buffer.from(JSON.stringify({ f: otherFarm, u: ownerId, t: Date.now(), n: 'x' })).toString('base64url');
      expect(() => xero.readState(`${forged}.${state.split('.')[1]}`)).toThrow(/not valid/);
      expect(() => xero.readState(`${payload}.AAAA`)).toThrow(/not valid/);

      // A connected farm, with a stand-in for Xero's API
      await systemDb.execute(sql`INSERT INTO xero_connections (farm_id, tenant_id, tenant_name, tokens, scopes, connected_by)
        VALUES (${farmId}, 'TEST-tenant', 'TEST Org', ${xero.seal({ access_token: 'TEST-access', refresh_token: 'TEST-refresh', expires_at: Date.now() + 3_600_000 })}, 'x', ${ownerId})`);
      const exp = (await one(sql`INSERT INTO expenses (farm_id, date, category, description, amount, vendor, invoice_number)
        VALUES (${farmId}, '2026-11-20', 'feed', 'TEST urea 2 t', 1840.50, 'TEST Fert Co', 'INV-TEST-1') RETURNING id`)).id;
      const calls: { method: string; url: string; headers: any; body: any }[] = [];
      const realFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async (input: any, init: any = {}) => {
        const u = String(input);
        if (!u.startsWith('https://api.xero.com/')) return realFetch(input, init);
        calls.push({ method: init.method ?? 'GET', url: u, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
        const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
        if (u.includes('/Contacts?searchTerm=')) return json({ Contacts: [{ ContactID: 'C-other', Name: 'TEST Fert Co Ltd' }] });
        if (u.endsWith('/Contacts')) return json({ Contacts: [{ ContactID: 'C-new', Name: 'TEST Fert Co' }] });
        if (u.endsWith('/Invoices')) return json({ Invoices: [{ InvoiceID: 'BILL-TEST-1' }] });
        if (u.endsWith('/Accounts')) return json({ Accounts: [{ Code: '400', Name: 'Fertiliser', Class: 'EXPENSE', Status: 'ACTIVE' }, { Code: '200', Name: 'Sales', Class: 'REVENUE', Status: 'ACTIVE' }] });
        return new Response('{}', { status: 404 });
      }) as any;
      try {
        expect((await request(app).get('/api/xero/accounts').set(as(owner))).body).toEqual([{ code: '400', name: 'Fertiliser' }]);
        const list = await request(app).get('/api/xero/expenses?from=2026-11-01&to=2026-11-30').set(as(owner));
        expect(list.body.map((e: any) => e.id)).toEqual([exp]);
        const sent = await request(app).post('/api/xero/send').set(as(owner)).send({ expenseIds: [exp], accountCode: '400', amountType: 'Inclusive' });
        expect(sent.body).toEqual({ sent: 1, failed: [], alreadySent: 0 });
        const bill = calls.find(x => x.url.endsWith('/Invoices'))!;
        expect(bill.headers['xero-tenant-id']).toBe('TEST-tenant');
        expect(bill.headers.Authorization).toBe('Bearer TEST-access');
        // The near-match "TEST Fert Co Ltd" isn't used: a contact with the exact name is added
        expect(bill.body.Invoices[0]).toEqual({
          Type: 'ACCPAY', Status: 'DRAFT', Contact: { ContactID: 'C-new' }, Date: '2026-11-20', DueDate: '2026-11-20',
          InvoiceNumber: 'INV-TEST-1', Reference: 'Pulse: feed', LineAmountTypes: 'Inclusive',
          LineItems: [{ Description: 'TEST urea 2 t', Quantity: 1, UnitAmount: 1840.5, AccountCode: '400' }],
        });
        const again = await request(app).post('/api/xero/send').set(as(owner)).send({ expenseIds: [exp], accountCode: '400', amountType: 'Inclusive' });
        expect(again.body).toEqual({ sent: 0, failed: [], alreadySent: 1 });
        expect((await one(sql`SELECT xero_invoice_id AS id FROM expenses WHERE id = ${exp}`)).id).toBe('BILL-TEST-1');
        const csv = await request(app).get('/api/xero/expenses.csv?from=2026-11-01&to=2026-11-30').set(as(owner));
        expect(csv.text).toContain('2026-11-20,TEST Fert Co,TEST urea 2 t,feed,1840.50,INV-TEST-1,yes');
      } finally {
        globalThis.fetch = realFetch;
      }
    } finally {
      for (const k of ['XERO_CLIENT_ID', 'XERO_CLIENT_SECRET', 'XERO_REDIRECT_URI']) {
        if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
      }
    }
  });
});
