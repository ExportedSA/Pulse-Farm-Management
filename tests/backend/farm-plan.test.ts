// Farm environment plan / freshwater farm plan (build guide C4).
//
// Builds the real API in-process against the database in .env with two TEST farms. Checks: every
// region's template loads, validates and names its sources; a stream and a critical source area
// drawn on the map's freshwater layer show in the plan with the paddock and land unit they're in;
// an action with a due date becomes a job, and the action is done when the job is; the plan exports
// as a PDF and a ZIP in the Canterbury template; workers can read but not change it; another farm
// can't see or change it. TEST rows are removed at the end. Needs DATABASE_URL and JWT_SECRET.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import JSZip from 'jszip';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
const LNG = 172.0101, LAT = -43.6501, W = 0.006, H = 0.0037;
const box = (x: number, y: number, w: number, h: number) =>
  ({ type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]] });
const flats = box(LNG, LAT, W, H);
const hill = box(LNG + W + 0.001, LAT, 0.003, H);
// A stream running across the flats paddock, west to east, about 400 m of it inside
const stream = { type: 'LineString', coordinates: [[LNG - 0.0005, LAT + H / 2], [LNG + W / 2, LAT + H / 2 + 0.0002], [LNG + W - 0.0005, LAT + H / 2]] };
const csa = box(LNG + 0.001, LAT + 0.0005, 0.0008, 0.0006);

describe('farm plan templates', () => {
  it('loads every region, each validated and with its sources', async () => {
    const { TEMPLATES, templateFor } = await import('../../server/domain/farm-plan-templates');
    const regions = TEMPLATES.map(t => t.key);
    for (const k of ['northland', 'auckland', 'waikato', 'bay_of_plenty', 'gisborne', 'hawkes_bay', 'taranaki', 'manawatu_whanganui',
      'wellington', 'tasman', 'nelson', 'marlborough', 'west_coast', 'canterbury', 'otago', 'southland']) expect(regions).toContain(k);
    for (const t of TEMPLATES) {
      expect(t.sources.length, t.key).toBeGreaterThan(0);
      for (const s of t.sources) expect(s.url, `${t.key} ${s.title}`).toMatch(/^https:\/\//);
      expect(t.council, t.key).toBeTruthy();
      expect(t.checkedOn, t.key).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(t.maps.length, t.key).toBeGreaterThan(0);
    }
    // Canterbury follows ECan's own FEP template: its management areas, each with targets
    const c = templateFor('canterbury')!;
    expect(c.kind).toBe('regional_fep');
    expect(c.sources.some(s => s.url.includes('ecan.govt.nz'))).toBe(true);
    for (const k of ['irrigation', 'nutrient', 'soil', 'effluent', 'waterbody', 'point_source', 'water_use']) {
      const area = c.areas.find(a => a.key === k);
      expect(area, k).toBeTruthy();
      expect(area!.targets.length, k).toBeGreaterThan(0);
    }
    // The other regions extend the national freshwater farm plan regulations
    const w = templateFor('waikato')!;
    expect(w.kind).toBe('freshwater_farm_plan');
    expect(w.sources.some(s => /legislation\.govt\.nz|environment\.govt\.nz/.test(s.url))).toBe(true);
  });
});

describe.skipIf(!live)('farm plan', { timeout: 90_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', worker = '', other = '';
  let farmId = '', otherFarm = '';
  let flatsId = '', hillId = '';
  let streamId = '', csaId = '';
  let planId = '', unitId = '', actionId = '', jobId = '';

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
      VALUES (${`TEST Plan ${role}`}, ${`test-plan-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return { id, token: generateToken({ userId: id, farmId: farm, role, name: `TEST Plan ${role}` } as any) };
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name, timezone) VALUES ('TEST Plan Farm', 'Pacific/Auckland') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Plan Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    ({ token: owner } = await member(farmId, 'owner'));
    ({ token: worker } = await member(farmId, 'worker'));
    ({ token: other } = await member(otherFarm, 'owner'));

    const p = await request(app).post('/api/farm-map/paddocks').set(as(owner)).send({ name: 'TEST Plan Flats', geometry: flats });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    flatsId = p.body.id;
    const h = await request(app).post('/api/farm-map/paddocks').set(as(owner)).send({ name: 'TEST Plan Hill', geometry: hill });
    expect(h.status, JSON.stringify(h.body)).toBe(201);
    hillId = h.body.id;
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

  it('draws a stream and a critical source area on the freshwater layer', async () => {
    const map = await request(app).get('/api/farm-map').set(as(owner));
    expect(map.status).toBe(200);
    const layer = map.body.layers.find((l: any) => l.key === 'freshwater');
    expect(layer, 'freshwater layer').toBeTruthy();
    // It has to say what it is, and a spring can't be drawn as a line
    const bare = await request(app).post('/api/farm-map/features').set(as(owner)).send({ layerId: layer.id, kind: 'line', name: 'TEST', geometry: stream });
    expect(bare.status).toBe(400);
    const spring = await request(app).post('/api/farm-map/features').set(as(owner))
      .send({ layerId: layer.id, kind: 'line', geometry: stream, properties: { waterType: 'spring' } });
    expect(spring.status).toBe(400);
    const s = await request(app).post('/api/farm-map/features').set(as(owner)).send({
      layerId: layer.id, kind: 'line', name: 'TEST Plan Creek', geometry: stream,
      properties: { waterType: 'stream', stockExcluded: 'partly', flow: 'permanent' },
    });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    streamId = s.body.id;
    const c = await request(app).post('/api/farm-map/features').set(as(owner)).send({
      layerId: layer.id, kind: 'polygon', name: 'TEST Plan Gateway swale', geometry: csa, properties: { waterType: 'csa', risk: 'high' },
    });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    csaId = c.body.id;
  });

  it('starts a Canterbury plan; only owners and managers can', async () => {
    const none = await request(app).get('/api/farm-plans').set(as(owner));
    expect(none.status).toBe(200);
    expect(none.body.plan).toBeNull();
    expect((await request(app).post('/api/farm-plans').set(as(worker)).send({ templateKey: 'canterbury' })).status).toBe(403);
    expect((await request(app).post('/api/farm-plans').set(as(owner)).send({ templateKey: 'atlantis' })).status).toBe(404);
    const res = await request(app).post('/api/farm-plans').set(as(owner)).send({ templateKey: 'canterbury' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    planId = res.body.id;
    // One plan at a time
    expect((await request(app).post('/api/farm-plans').set(as(owner)).send({ templateKey: 'waikato' })).status).toBe(409);
  });

  it('lists the waterways from the map by paddock and land unit', async () => {
    const u = await request(app).post(`/api/farm-plans/${planId}/units`).set(as(owner)).send({
      name: 'TEST Irrigated flats', pastureIds: [flatsId], landUse: 'Dairy', irrigated: true, risks: { n_leach: 'high', p_loss: 'medium' },
    });
    expect(u.status, JSON.stringify(u.body)).toBe(201);
    unitId = u.body.id;
    await request(app).post(`/api/farm-plans/${planId}/units`).set(as(owner)).send({ name: 'TEST Hill', pastureIds: [hillId] });
    // A risk the Canterbury template doesn't have is refused
    expect((await request(app).post(`/api/farm-plans/${planId}/units`).set(as(owner)).send({ name: 'TEST X', risks: { made_up: 'high' } })).status).toBe(400);

    const res = await request(app).get('/api/farm-plans').set(as(worker));
    expect(res.status).toBe(200);
    expect(res.body.canEdit).toBe(false);
    const view = res.body.plan;
    expect(view.template.key).toBe('canterbury');
    const creek = view.features.find((f: any) => f.id === streamId);
    expect(creek.label).toBe('River or stream');
    expect(creek.paddocks.map((p: any) => p.name)).toEqual(['TEST Plan Flats']);
    expect(creek.lengthM).toBeGreaterThan(400);
    expect(creek.stockExcluded).toBe('partly');
    const swale = view.features.find((f: any) => f.id === csaId);
    expect(swale.areaHa).toBeGreaterThan(0);
    const unit = view.units.find((x: any) => x.id === unitId);
    expect(unit.features.map((f: any) => f.name)).toEqual(expect.arrayContaining(['TEST Plan Creek', 'TEST Plan Gateway swale']));
    expect(unit.waterbodies).toBe(1);
    expect(view.units.find((x: any) => x.name === 'TEST Hill').features).toEqual([]);
    // The map checklist sees the stream; evidence reports it isn't fully fenced
    expect(view.mapChecklist.length).toBeGreaterThan(10);
    expect(view.mapChecklist.some((m: any) => m.present === true)).toBe(true);
    const waterways = view.evidence.find((e: any) => e.key === 'waterways');
    expect(waterways.lines.join(' ')).toContain('TEST Plan Creek');
    expect(view.evidence.find((e: any) => e.key === 'csa').lines.join(' ')).toContain('TEST Plan Gateway swale (high risk)');
    expect(view.evidence.some((e: any) => e.key === 'nitrogen')).toBe(true);
  });

  it('turns an action with a due date into a job, and marks it done when the job is', async () => {
    const due = '2027-04-30';
    expect((await request(app).post(`/api/farm-plans/${planId}/actions`).set(as(worker)).send({ text: 'TEST nope' })).status).toBe(403);
    const a = await request(app).post(`/api/farm-plans/${planId}/actions`).set(as(owner)).send({
      text: 'TEST Fence the creek through the flats', areaKey: 'waterbody', unitIds: [unitId], mapFeatureId: streamId, dueDate: due,
    });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    actionId = a.body.id;
    let view = (await request(app).get('/api/farm-plans').set(as(owner))).body.plan;
    let action = view.actions.find((x: any) => x.id === actionId);
    expect(action.job).toBeTruthy();
    expect(action.state).toBe('planned');
    jobId = action.job.id;
    const job = await one(sql`SELECT title, map_feature_id, pasture_id, category, to_char(due_date, 'YYYY-MM-DD') AS due FROM jobs WHERE id = ${jobId}`);
    expect(job.title).toBe('Farm plan: TEST Fence the creek through the flats');
    expect(job.map_feature_id).toBe(streamId);
    expect(job.pasture_id).toBe(flatsId);
    expect(job.due).toBe(due);
    // It follows the job, so it can't be marked done by hand
    expect((await request(app).patch(`/api/farm-plans/actions/${actionId}`).set(as(owner)).send({ state: 'done' })).status).toBe(409);
    const done = await request(app).post(`/api/jobs/${jobId}/complete`).set(as(owner)).send({});
    expect(done.status, JSON.stringify(done.body)).toBeLessThan(300);
    view = (await request(app).get('/api/farm-plans').set(as(owner))).body.plan;
    action = view.actions.find((x: any) => x.id === actionId);
    expect(action.state).toBe('done');
    expect(action.doneAt).toBeTruthy();

    // An existing practice is recorded as done with no job
    const e = await request(app).post(`/api/farm-plans/${planId}/actions`).set(as(owner)).send({ text: 'TEST Soil moisture probes in use', areaKey: 'irrigation', existing: true });
    expect(e.status).toBe(201);
    view = (await request(app).get('/api/farm-plans').set(as(owner))).body.plan;
    expect(view.actions.find((x: any) => x.id === e.body.id)).toMatchObject({ state: 'done', job: null });
    // Practices are ticked from the template's list only
    const target = view.template.areas.find((x: any) => x.key === 'waterbody').targets[0];
    expect((await request(app).put(`/api/farm-plans/${planId}/answers`).set(as(owner))
      .send({ areaKey: 'waterbody', targetCode: target.code, practices: [target.practices[0].text], notes: 'TEST' })).status).toBe(200);
    expect((await request(app).put(`/api/farm-plans/${planId}/answers`).set(as(owner))
      .send({ areaKey: 'waterbody', targetCode: target.code, practices: ['TEST made up'] })).status).toBe(400);
  });

  it('exports in the Canterbury template as a PDF and a ZIP of CSVs', async () => {
    const pdf = await request(app).get(`/api/farm-plans/${planId}/export/pdf`).set(as(owner)).buffer(true).parse(binary);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect(pdf.headers['content-disposition']).toContain('canterbury-farm-plan');
    const zip = await request(app).get(`/api/farm-plans/${planId}/export/zip`).set(as(worker)).buffer(true).parse(binary);
    expect(zip.status).toBe(200);
    const files = await JSZip.loadAsync(zip.body as Buffer);
    const names = Object.keys(files.files);
    for (const f of ['01-property.csv', '02-map-checklist.csv', '03-features.csv', '04-land-units.csv', '05-practices.csv', '06-actions.csv', 'about.txt']) expect(names).toContain(f);
    const features = await files.file('03-features.csv')!.async('string');
    expect(features).toContain('TEST Plan Creek');
    expect(features).toContain('TEST Plan Flats');
    const units = await files.file('04-land-units.csv')!.async('string');
    expect(units).toMatch(/TEST Irrigated flats,TEST Plan Flats,.*TEST Plan Creek/);
    const actions = await files.file('06-actions.csv')!.async('string');
    expect(actions).toContain('TEST Fence the creek through the flats');
    expect(actions).toContain('2027-04-30');
    const about = await files.file('about.txt')!.async('string');
    expect(about).toContain('Environment Canterbury');
    expect(about).toContain('does not certify');
  });

  it("keeps the plan to its farm", async () => {
    const theirs = await request(app).get('/api/farm-plans').set(as(other));
    expect(theirs.status).toBe(200);
    expect(theirs.body.plan).toBeNull();
    expect((await request(app).get(`/api/farm-plans/${planId}`).set(as(other))).status).toBe(404);
    expect((await request(app).get(`/api/farm-plans/${planId}/export/pdf`).set(as(other))).status).toBe(404);
    expect((await request(app).patch(`/api/farm-plans/${planId}`).set(as(other)).send({ name: 'TEST hijack' })).status).toBe(404);
    expect((await request(app).patch(`/api/farm-plans/units/${unitId}`).set(as(other)).send({ name: 'TEST hijack' })).status).toBe(404);
    expect((await request(app).delete(`/api/farm-plans/actions/${actionId}`).set(as(other))).status).toBe(404);
    // Their own plan can't point at this farm's map feature
    const mine = await request(app).post('/api/farm-plans').set(as(other)).send({ templateKey: 'otago' });
    expect(mine.status).toBe(201);
    expect((await request(app).post(`/api/farm-plans/${mine.body.id}/actions`).set(as(other)).send({ text: 'TEST', mapFeatureId: streamId })).status).toBe(404);
    expect((await request(app).post(`/api/farm-plans/${mine.body.id}/units`).set(as(other)).send({ name: 'TEST', pastureIds: [flatsId] })).status).toBe(404);
    const row = await one(sql`SELECT name FROM farm_plans WHERE id = ${planId}`);
    expect(row.name).not.toBe('TEST hijack');
  });
});
