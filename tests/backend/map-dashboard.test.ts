// The farm map as a dashboard (build guide M4).
//
// Builds the real API in-process against the database in .env with two TEST farms, puts fictional
// records on three TEST paddocks (pasture walk readings, animal moves, a last-grazed date,
// fertiliser and effluent records, spray restrictions) and checks that each colour layer reads them:
// pasture cover from the latest walk, days since grazed (and being grazed now), nitrogen this season
// in kg N/ha counted only from an analysis, restrictions in force now, and the date of the data on
// each. Soil tests aren't recorded in Pulse yet, so that layer says so. Another farm sees none of it.
// TEST rows are removed at the end. Needs DATABASE_URL and JWT_SECRET; skipped without them.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;

const LNG = 175.4101, LAT = -37.8001, D = 0.003;
const box = (x: number) => ({ type: 'Polygon', coordinates: [[[x, LAT], [x + D, LAT], [x + D, LAT + D], [x, LAT + D], [x, LAT]]] });
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe.skipIf(!live)('the farm map as a dashboard', { timeout: 60_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', other = '', ownerId = '';
  let farmId = '', otherFarm = '';
  const pdk: string[] = [];

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const layer = async (name: string, token = owner, q = '') => {
    const res = await request(app).get(`/api/farm-map/dashboard/${name}${q}`).set(as(token));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as { values: { pastureId: string; value: number | null; state?: string; date: string | null; detail: string }[]; dataDate: string | null; notes: string[]; season?: string };
  };
  const valueOf = (body: any, id: string) => body.values.find((v: any) => v.pastureId === id);

  async function member(farm: string, role: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const id = (await one(sql`INSERT INTO users (name, email, password)
      VALUES (${`TEST Dash ${role}`}, ${`test-dash-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return { id, token: generateToken({ userId: id, farmId: farm, role, name: `TEST Dash ${role}` } as any) };
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Dash Farm A') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Dash Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    const o = await member(farmId, 'owner');
    owner = o.token; ownerId = o.id;
    other = (await member(otherFarm, 'owner')).token;
    for (let i = 0; i < 3; i++) {
      const p = await request(app).post('/api/farm-map/paddocks').set(as(owner)).send({ name: `TEST Dash ${i + 1}`, geometry: box(LNG + i * D) });
      expect(p.status, JSON.stringify(p.body)).toBe(201);
      pdk.push(p.body.id);
    }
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

  it('pasture cover: each paddock its latest walk reading, with the walk date', async () => {
    const empty = await layer('cover');
    expect(empty.values).toEqual([]);
    expect(empty.dataDate).toBeNull();

    const send = (date: string, ms: { pastureId: string; coverKgDmHa: number }[]) =>
      request(app).post('/api/pasture-walks/measurements/quick').set(as(owner)).send({ measurementDate: date, measurements: ms });
    expect((await send(daysAgo(9), [{ pastureId: pdk[0], coverKgDmHa: 2100 }, { pastureId: pdk[1], coverKgDmHa: 2600 }])).status).toBeLessThan(300);
    expect((await send(daysAgo(2), [{ pastureId: pdk[0], coverKgDmHa: 2450 }])).status).toBeLessThan(300);

    const cover = await layer('cover');
    expect(valueOf(cover, pdk[0])).toMatchObject({ value: 2450, date: daysAgo(2) });
    expect(valueOf(cover, pdk[1])).toMatchObject({ value: 2600, date: daysAgo(9) });
    expect(valueOf(cover, pdk[2])).toBeUndefined();
    expect(cover.dataDate).toBe(daysAgo(2));
  });

  it('days since grazed: from animal moves and the paddock date; stock in a paddock now shows it being grazed', async () => {
    const animal = (await one(sql`INSERT INTO animals (farm_id, name, status) VALUES (${farmId}, 'TEST cow', 'active') RETURNING id`)).id;
    const move = (to: string) => request(app).post('/api/bulk/animals/pasture').set(as(owner)).send({ animalIds: [animal], pastureId: to, movedBy: ownerId });
    expect((await move(pdk[0])).status).toBe(200);
    expect((await move(pdk[1])).status).toBe(200);
    await systemDb.execute(sql`UPDATE pastures SET last_grazed = ${daysAgo(12)} WHERE id = ${pdk[2]}`);

    const grazed = await layer('grazed');
    expect(valueOf(grazed, pdk[0])).toMatchObject({ value: 0, date: daysAgo(0) });
    expect(valueOf(grazed, pdk[0]).detail).toMatch(/stock moved out/);
    expect(valueOf(grazed, pdk[1])).toMatchObject({ state: 'grazing', value: 0 });
    expect(valueOf(grazed, pdk[2])).toMatchObject({ value: 12, date: daysAgo(12) });
  });

  it('nitrogen this season: kg N/ha from records with an analysis; others are listed as not counted', async () => {
    const record = (body: any) => request(app).post('/api/records').set(as(owner)).send({ occurredAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), ...body });
    // 100 kg/ha of a product with 46% N on paddock 1: 46 kg N/ha
    expect((await record({ type: 'fertiliser', title: 'TEST urea', pastureIds: [pdk[0]], details: { product: 'TEST urea', rate: 100, nPercent: 46 } })).status).toBe(201);
    // 50 kg/ha of 20% N over paddocks 1 and 2: 10 kg N/ha on each
    expect((await record({ type: 'fertiliser', title: 'TEST blend', pastureIds: [pdk[0], pdk[1]], details: { product: 'TEST blend', rate: 50, nPercent: 20 } })).status).toBe(201);
    // Effluent with its own analysis: 100 m³ at 0.5 kg N/m³ over paddock 3
    expect((await record({ type: 'effluent', title: 'TEST effluent', pastureIds: [pdk[2]], details: { volumeM3: 100, nKgPerM3: 0.5 } })).status).toBe(201);
    // An unverified analysis is not counted (and not guessed)
    expect((await record({ type: 'fertiliser', title: 'TEST unknown', pastureIds: [pdk[1]], details: { product: 'TEST unknown', rate: 100, analysisUnverified: true } })).status).toBe(201);

    const n = await layer('nitrogen');
    expect(n.season).toMatch(/^\d{4}\/\d{2}$/);
    expect(valueOf(n, pdk[0]).value).toBe(56);
    expect(valueOf(n, pdk[1]).value).toBe(10);
    expect(valueOf(n, pdk[1]).detail).toMatch(/1 record not counted/);
    const ha3 = Number((await one(sql`SELECT area_ha FROM paddock_boundaries WHERE pasture_id = ${pdk[2]} AND valid_to IS NULL`)).area_ha);
    expect(valueOf(n, pdk[2]).value).toBeCloseTo(Math.round((50 / ha3) * 10) / 10, 5);
    expect(valueOf(n, pdk[2]).detail).toMatch(/effluent/);
    expect(n.dataDate).toBe(daysAgo(3));
    expect(n.notes.join(' ')).toMatch(/1 record not counted/);
    // A season with nothing in it
    const old = await layer('nitrogen', owner, '?season=2001/02');
    expect(old.values).toEqual([]);
  });

  it('spray restrictions: in force now on the paddocks sprayed, unresolved ones too', async () => {
    const sprayed = async (pastureId: string, status: string, endsAt: string | null) => {
      const app1 = (await one(sql`INSERT INTO applications (farm_id, activity, status, completed_at, title)
        VALUES (${farmId}, 'spray', 'completed', now() - interval '1 day', 'TEST spray') RETURNING id`)).id;
      await systemDb.execute(sql`INSERT INTO application_lines (farm_id, application_id, pasture_id, name, geom)
        SELECT ${farmId}, ${app1}, ${pastureId}, 'TEST line', geom FROM paddock_boundaries WHERE pasture_id = ${pastureId} AND valid_to IS NULL`);
      await systemDb.execute(sql`INSERT INTO restrictions (farm_id, application_id, kind, status, ends_at)
        VALUES (${farmId}, ${app1}, 'grazing', ${status}, ${endsAt}::timestamp)`);
    };
    await sprayed(pdk[0], 'confirmed', new Date(Date.now() + 5 * 86_400_000).toISOString());
    await sprayed(pdk[1], 'unresolved', null);
    await sprayed(pdk[2], 'confirmed', new Date(Date.now() - 86_400_000).toISOString()); // already over

    const r = await layer('restrictions');
    expect(valueOf(r, pdk[0])).toMatchObject({ state: 'active' });
    expect(valueOf(r, pdk[0]).detail).toMatch(/No grazing until/);
    expect(valueOf(r, pdk[1])).toMatchObject({ state: 'unresolved' });
    expect(valueOf(r, pdk[2])).toBeUndefined();
    expect(r.dataDate).toBe(new Date().toISOString().slice(0, 10));
  });

  it("soil tests aren't recorded yet, and the layer says so", async () => {
    const soil = await layer('soil');
    expect(soil.values).toEqual([]);
    expect(soil.notes[0]).toMatch(/Soil tests aren't recorded/);
    expect((await request(app).get('/api/farm-map/dashboard/biomass').set(as(owner))).status).toBe(400);
  });

  it("another farm sees none of this farm's values", async () => {
    for (const name of ['cover', 'grazed', 'nitrogen', 'restrictions']) {
      const body = await layer(name, other);
      expect(body.values.filter(v => pdk.includes(v.pastureId))).toEqual([]);
    }
  });
});
