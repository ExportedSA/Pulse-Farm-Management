// Audit pack (any period, 12 months by default) and auditor links (build guide C5).
//
// Builds the real API in-process against the database in .env with two TEST farms. Checks: the pack
// builds in under a minute with every section (treatments with milk and meat withholding,
// fertiliser with its docket and GPS, the nitrogen check against the 190 kg N/ha cap, training,
// incidents, NAIT actions, the NAIT and stock reconciliations); it downloads as PDF and as a ZIP of
// CSVs; only owners and managers see it; an auditor's link opens it read-only without signing in and
// every open is logged; an expired or turned-off link doesn't open and isn't logged; another farm
// can't see or change any of it. TEST rows are removed at the end. Needs DATABASE_URL and JWT_SECRET.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import JSZip from 'jszip';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { addDays } from '../../shared/nait-rules';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());

describe.skipIf(!live)('12-month audit pack', { timeout: 90_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', manager = '', worker = '', other = '';
  let ownerId = '';
  let farmId = '', otherFarm = '';
  let packId = '';
  let linkPath = '';
  let linkId = '';

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const binary = (res: any, cb: (err: any, data: Buffer) => void) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  };

  async function member(farm: string, role: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const id = (await one(sql`INSERT INTO users (name, email, password)
      VALUES (${`TEST Audit ${role}`}, ${`test-audit-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return { id, token: generateToken({ userId: id, farmId: farm, role, name: `TEST Audit ${role}` } as any) };
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name, nait_number) VALUES ('TEST Audit Pūkeko Farm', 'TEST-NAIT-A') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Audit Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    ({ id: ownerId, token: owner } = await member(farmId, 'owner'));
    ({ token: manager } = await member(farmId, 'manager'));
    ({ token: worker } = await member(farmId, 'worker'));
    ({ token: other } = await member(otherFarm, 'owner'));

    // TEST records inside the last 12 months
    const day = addDays(today, -20);
    const paddock = (await one(sql`INSERT INTO pastures (farm_id, name, area) VALUES (${farmId}, 'TEST Paddock 1', 10) RETURNING id`)).id;
    await systemDb.execute(sql`INSERT INTO farm_records (farm_id, type, title, occurred_at, recorded_by, pasture_ids, latitude, longitude, details)
      VALUES (${farmId}, 'fertiliser', 'TEST Urea', ${`${day} 10:00`}, ${ownerId}, ${JSON.stringify([paddock])}::jsonb, -43.5, 172.1,
        ${JSON.stringify({ product: 'TEST Urea', rate: 100, nPercent: 46, docketNumber: 'TEST-D-1', applicationMethod: 'Spreader' })}::jsonb)`);
    const cow = (await one(sql`INSERT INTO animals (farm_id, visual_id, eid, sex, date_of_birth, status)
      VALUES (${farmId}, 'A1', '982 000000000201', 'female', '2020-08-01', 'active') RETURNING id`)).id;
    await systemDb.execute(sql`INSERT INTO animal_treatments (farm_id, animal_id, staff_member_id, staff_member, date_time, condition,
        treatment_type, milk_withdrawal_days, meat_withholding_hours, meat_clear_at)
      VALUES (${farmId}, ${cow}, ${ownerId}, 'TEST Owner', ${`${day}T09:00:00.000Z`}, 'TEST Mastitis', 'TEST Product', 4, 168, ${`${addDays(day, 7)} 09:00`})`);
    await systemDb.execute(sql`INSERT INTO safety_incidents (farm_id, type, description, severity, occurred_at, reported_by)
      VALUES (${farmId}, 'near_miss', 'TEST quad near miss', 'minor', ${`${day} 12:00`}, ${ownerId})`);
    const profile = (await one(sql`INSERT INTO staff_profiles (farm_id, user_id, position) VALUES (${farmId}, ${ownerId}, 'TEST Manager') RETURNING id`)).id;
    await systemDb.execute(sql`INSERT INTO staff_certifications (farm_id, staff_profile_id, name, type, issuing_body, issue_date, expiry_date)
      VALUES (${farmId}, ${profile}, 'TEST Growsafe', 'certification', 'TEST Body', ${addDays(today, -100)}, ${addDays(today, 600)})`);
    // A sale queues a NAIT movement
    const sold = (await one(sql`INSERT INTO animals (farm_id, visual_id, eid, sex, date_of_birth, status)
      VALUES (${farmId}, 'A2', '982 000000000202', 'female', '2020-08-01', 'active') RETURNING id`)).id;
    const sale = await request(app).post('/api/animal-events/departures').set(as(owner))
      .send({ kind: 'sale', date: addDays(today, -5), animalIds: [sold], otherParty: 'TEST Buyer', otherPartyNait: 'TEST-NAIT-B' });
    expect(sale.status, JSON.stringify(sale.body)).toBe(201);
  }, 120_000);

  afterAll(async () => {
    if (systemDb && farms.length) {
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
      for (const id of people) await systemDb.execute(sql`DELETE FROM users WHERE id = ${id}`);
    }
  }, 120_000);

  it('builds the 12-month pack in under a minute, with every section', async () => {
    const started = Date.now();
    const res = await request(app).post('/api/audit-packs').set(as(owner)).send({});
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(Date.now() - started).toBeLessThan(60_000);
    expect(res.body.buildMs).toBeLessThan(60_000);
    packId = res.body.id;
    expect(res.body.to).toBe(today);
    const { twelveMonthsTo } = await import('../../server/domain/compliance-pack');
    expect(res.body.from).toBe(twelveMonthsTo(today).from);
    expect(twelveMonthsTo('2026-12-07')).toEqual({ from: '2025-12-08', to: '2026-12-07' });
    const keys = res.body.sections.map((s: any) => s.key);
    for (const k of ['treatments', 'spray', 'nutrients', 'jobs', 'nitrogen', 'nitrogen_paddocks', 'training', 'incidents',
      'nait_actions', 'nait_check', 'stock_reconciliation', 'stock', 'documents']) expect(keys).toContain(k);

    const pack = (await request(app).get(`/api/audit-packs/${packId}`).set(as(owner))).body;
    const section = (key: string) => pack.sections.find((s: any) => s.key === key);
    const row = (key: string, header: string, value: string) => {
      const s = section(key);
      const i = s.headers.indexOf(header);
      expect(i, `${key} has ${header}`).toBeGreaterThanOrEqual(0);
      return s.rows.find((r: string[]) => r[i] === value);
    };
    // Treatments with milk and meat withholding
    expect(row('treatments', 'Condition', 'TEST Mastitis')).toEqual(expect.arrayContaining(['4', '7']));
    // Fertiliser with its docket and GPS
    const fert = row('nutrients', 'Product', 'TEST Urea');
    expect(fert).toEqual(expect.arrayContaining(['-43.50000, 172.10000', 'TEST-D-1']));
    // Nitrogen: 100 kg/ha of 46% N on 10 ha = 460 kg, 46 kg N/ha, within the 190 cap (NES-F reg 32)
    const n = section('nitrogen');
    expect(n.source).toMatch(/National Environmental Standards for Freshwater.*reg 32.*190/);
    expect(n.rows[0]).toEqual(expect.arrayContaining(['460', '46', '46 (TEST Paddock 1)', '190', 'Yes']));
    expect(row('nitrogen_paddocks', 'Paddock', 'TEST Paddock 1')).toEqual(['TEST Paddock 1', '10', '46', 'No']);
    expect(row('training', 'Training or certificate', 'TEST Growsafe')).toEqual(expect.arrayContaining(['TEST Audit owner', 'TEST Manager', 'Current']));
    expect(row('incidents', 'What happened', 'TEST quad near miss')).toEqual(expect.arrayContaining(['Near miss', 'Minor', 'Open']));
    expect(row('nait_actions', 'Other NAIT number', 'TEST-NAIT-B')).toEqual(expect.arrayContaining(['A2', 'Sending movement', addDays(today, -3), 'To do', 'Overdue']));
    expect(section('nait_check').rows.length).toBeGreaterThan(0);
  });

  it('downloads as a PDF and a ZIP of CSVs; only owners and managers see it', async () => {
    const pdf = await request(app).get(`/api/audit-packs/${packId}/pdf`).set(as(manager)).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const zipRes = await request(app).get(`/api/audit-packs/${packId}/zip`).set(as(owner)).buffer(true).parse(binary);
    expect(zipRes.status).toBe(200);
    const zip = await JSZip.loadAsync(zipRes.body as Buffer);
    const names = Object.keys(zip.files);
    expect(names).toContain('about.txt');
    const nitrogen = names.find(n => n.endsWith('-nitrogen.csv'))!;
    // The CSV keeps the exact text (the PDF can't show macrons)
    expect(await zip.file(nitrogen)!.async('string')).toContain('Cap (kg N/ha/year)');
    const csv = await request(app).get(`/api/audit-packs/${packId}/csv/incidents`).set(as(owner));
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('TEST quad near miss');

    expect((await request(app).get('/api/audit-packs').set(as(worker))).status).toBe(403);
    expect((await request(app).post('/api/audit-packs').set(as(worker)).send({})).status).toBe(403);
    expect((await request(app).get(`/api/audit-packs/${packId}`).set(as(worker))).status).toBe(403);
    expect((await request(app).get(`/api/audit-packs/${packId}`).set(as(other))).status).toBe(404);
    expect((await request(app).get(`/api/audit-packs/${packId}/pdf`).set(as(other))).status).toBe(404);
  });

  it('builds for any period and whoever it’s for, and refuses periods that don’t make sense', async () => {
    const res = await request(app).post('/api/audit-packs').set(as(owner))
      .send({ from: addDays(today, -30), to: addDays(today, -10), preparedFor: 'TEST Processor' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ from: addDays(today, -30), to: addDays(today, -10), preparedFor: 'TEST Processor' });
    const pack = (await request(app).get(`/api/audit-packs/${res.body.id}`).set(as(owner))).body;
    const nutrients = pack.sections.find((s: any) => s.key === 'nutrients');
    expect(nutrients.rows.some((r: string[]) => r.includes('TEST Urea'))).toBe(true);
    const listed = (await request(app).get('/api/audit-packs').set(as(owner))).body;
    expect(listed.packs.find((p: any) => p.id === res.body.id).preparedFor).toBe('TEST Processor');
    expect(listed.maxPackDays).toBeGreaterThanOrEqual(3 * 365);
    const zipRes = await request(app).get(`/api/audit-packs/${res.body.id}/zip`).set(as(owner)).buffer(true).parse(binary);
    const about = await (await JSZip.loadAsync(zipRes.body as Buffer)).file('about.txt')!.async('string');
    expect(about).toContain('Prepared for TEST Processor');
    expect(about).toContain(`Records for ${addDays(today, -30)} to ${addDays(today, -10)}`);

    // A period that ends before the fertiliser leaves it out
    const before = await request(app).post('/api/audit-packs').set(as(owner)).send({ from: addDays(today, -60), to: addDays(today, -25) });
    expect(before.status).toBe(201);
    expect(before.body.preparedFor).toBeNull();
    const earlier = (await request(app).get(`/api/audit-packs/${before.body.id}`).set(as(owner))).body;
    expect(earlier.sections.find((s: any) => s.key === 'nutrients').rows.some((r: string[]) => r.includes('TEST Urea'))).toBe(false);

    const bad = async (body: object) => (await request(app).post('/api/audit-packs').set(as(owner)).send(body));
    expect((await bad({ from: addDays(today, -10), to: addDays(today, -20) })).status).toBe(400);
    expect((await bad({ from: addDays(today, -10), to: addDays(today, 1) })).status).toBe(400);
    expect((await bad({ from: addDays(today, -1200), to: today })).status).toBe(400);
    expect((await bad({ from: addDays(today, -10) })).status).toBe(400);
    expect((await bad({ from: '2026-02-30', to: '2026-03-10' })).status).toBe(400);
    expect((await bad({ preparedFor: 'x'.repeat(201) })).status).toBe(400);
  });

  it('an auditor’s link opens the pack read-only without signing in, and every open is logged', async () => {
    expect((await request(app).post(`/api/audit-packs/${packId}/links`).set(as(owner)).send({ label: 'TEST Auditor', days: 91 })).status).toBe(400);
    expect((await request(app).post(`/api/audit-packs/${packId}/links`).set(as(other)).send({ label: 'TEST', days: 7 })).status).toBe(404);
    const made = await request(app).post(`/api/audit-packs/${packId}/links`).set(as(owner)).send({ label: 'TEST Auditor', days: 7 });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    linkPath = made.body.path;
    linkId = made.body.id;
    expect(linkPath).toMatch(/^\/audit\/[A-Za-z0-9_-]{43}$/);
    const token = linkPath.split('/').pop()!;
    // Only the hash is stored
    expect((await one(sql`SELECT count(*)::int AS n FROM audit_links WHERE token_hash = ${token}`)).n).toBe(0);

    const opened = await request(app).get(`/api/audit-share/${token}`);
    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({ readOnly: true, sharedWith: 'TEST Auditor', farmName: 'TEST Audit Pūkeko Farm' });
    expect(opened.body.sections.find((s: any) => s.key === 'nitrogen').rows[0]).toContain('46');
    const pdf = await request(app).get(`/api/audit-share/${token}/pdf`).buffer(true).parse(binary);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await request(app).get(`/api/audit-share/${token}/csv/training`)).text).toContain('TEST Growsafe');
    expect((await request(app).get(`/api/audit-share/${token}/csv/nope`)).status).toBe(404);
    // Nothing can be changed through it
    expect((await request(app).post(`/api/audit-share/${token}`).send({})).status).toBe(405);
    expect((await request(app).delete(`/api/audit-share/${token}`)).status).toBe(405);

    const views = await request(app).get(`/api/audit-packs/links/${linkId}/views`).set(as(owner));
    expect(views.status).toBe(200);
    expect(views.body.map((v: any) => v.what).sort()).toEqual(['csv training', 'page', 'pdf']);
    const list = (await request(app).get('/api/audit-packs').set(as(owner))).body.packs;
    expect(list.find((p: any) => p.id === packId).links[0]).toMatchObject({ label: 'TEST Auditor', state: 'open', views: 3 });
    // Another farm can't see the views or turn the link off
    expect((await request(app).get(`/api/audit-packs/links/${linkId}/views`).set(as(other))).status).toBe(404);
    expect((await request(app).post(`/api/audit-packs/links/${linkId}/revoke`).set(as(other))).status).toBe(404);
  });

  it('an expired or turned-off link doesn’t open, and isn’t logged', async () => {
    const token = linkPath.split('/').pop()!;
    expect((await request(app).get('/api/audit-share/not-a-real-token')).status).toBe(404);
    expect((await request(app).get(`/api/audit-share/${'x'.repeat(43)}`)).status).toBe(404);

    await systemDb.execute(sql`UPDATE audit_links SET expires_at = now() - interval '1 minute' WHERE id = ${linkId}`);
    const expired = await request(app).get(`/api/audit-share/${token}`);
    expect(expired.status).toBe(410);
    expect(expired.body.error).toMatch(/expired/);

    await systemDb.execute(sql`UPDATE audit_links SET expires_at = now() + interval '1 day' WHERE id = ${linkId}`);
    expect((await request(app).post(`/api/audit-packs/links/${linkId}/revoke`).set(as(owner))).status).toBe(200);
    const off = await request(app).get(`/api/audit-share/${token}`);
    expect(off.status).toBe(410);
    expect(off.body.error).toMatch(/turned this link off/);
    expect((await one(sql`SELECT count(*)::int AS n FROM audit_link_views WHERE link_id = ${linkId}`)).n).toBe(3);
  });
});
