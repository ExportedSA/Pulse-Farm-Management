// Fence and capital works planner (build guide M3).
//
// Builds the real API in-process against the database in .env with two TEST farms, and checks that:
// a planned 420 m fence across a paddock shows its length, a cost of metres × the rate entered (the
// test's own fictional rate; Pulse supplies none) and the two paddocks it would make with their
// areas; the plan becomes a job pinned halfway along the fence; marking the job done puts the fence
// on the map and really splits the paddock, keeping its boundary history, once only; a split that
// can't be made when the job is done (paddocks layer locked) can be tried again; and another farm
// can't see, use or link to any of it. TEST rows are removed at the end.
// Needs DATABASE_URL and JWT_SECRET; skipped without them.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;

// A fictional paddock about 528 m east-west by 411 m north-south, and a second one beside it
const LNG = 175.3101, LAT = -37.7901, W = 0.006, H = 0.0037;
const box = (x: number, y: number, w: number, h: number) =>
  ({ type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]] });
const paddock = box(LNG, LAT, W, H);
const second = box(LNG + W + 0.001, LAT, 0.003, H);
const FENCE_X = LNG + 0.002;
const RATE = 12.5; // fictional, entered by the test as the farmer would

describe.skipIf(!live)('fence and capital works planner', { timeout: 60_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', worker = '', viewer = '', other = '';
  let farmId = '', otherFarm = '', paddockId = '', secondId = '', worksId = '', jobId = '';
  let fence: { type: 'LineString'; coordinates: number[][] };
  let westHa = 0, eastHa = 0;

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const all = async (q: any) => ((await systemDb.execute(q)) as any).rows as any[];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function member(farm: string, role: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const id = (await one(sql`INSERT INTO users (name, email, password)
      VALUES (${`TEST Works ${role}`}, ${`test-works-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return generateToken({ userId: id, farmId: farm, role, name: `TEST Works ${role}` } as any);
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Works Farm A') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Works Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    owner = await member(farmId, 'owner');
    worker = await member(farmId, 'worker');
    viewer = await member(farmId, 'viewer');
    other = await member(otherFarm, 'owner');

    // A fence exactly 420 m long on the ground, running north from 4-5 m south of the paddock
    // to past its north edge
    const startLat = LAT - 0.00004;
    const end = await one(sql`
      SELECT ST_X(e) AS lng, ST_Y(e) AS lat FROM
        (SELECT ST_Project(ST_SetSRID(ST_MakePoint(${FENCE_X}, ${startLat}), 4326)::geography, 420, 0)::geometry AS e) x`);
    fence = { type: 'LineString', coordinates: [[FENCE_X, startLat], [Number(end.lng), Number(end.lat)]] };
    // The two parts the fence should leave, worked out independently
    const areas = await one(sql`
      SELECT ST_Area(ST_GeomFromGeoJSON(${JSON.stringify(box(LNG, LAT, FENCE_X - LNG, H))})::geography) / 10000 AS west,
             ST_Area(ST_GeomFromGeoJSON(${JSON.stringify(box(FENCE_X, LAT, LNG + W - FENCE_X, H))})::geography) / 10000 AS east`);
    westHa = Number(areas.west);
    eastHa = Number(areas.east);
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

  it('previews a 420 m fence: its cost at the entered rate and the two paddocks it makes', async () => {
    const p = await request(app).post('/api/farm-map/paddocks').set(as(owner)).send({ name: 'TEST Works Big flat', geometry: paddock });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    paddockId = p.body.id;
    const s = await request(app).post('/api/farm-map/paddocks').set(as(owner)).send({ name: 'TEST Works Creek', geometry: second });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    secondId = s.body.id;

    const preview = await request(app).post('/api/farm-map/works/preview').set(as(viewer))
      .send({ kind: 'fence', geometry: fence, ratePerM: RATE, splitsPastureId: paddockId });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.lengthM).toBeCloseTo(420, 1);
    expect(preview.body.cost).toBe(Math.round(preview.body.lengthM * RATE * 100) / 100);
    expect(preview.body.crosses.map((c: any) => c.id)).toEqual([paddockId]);
    // The larger part stays with the paddock; the smaller becomes the new one
    expect(preview.body.split.kept.areaHa).toBeCloseTo(eastHa, 2);
    expect(preview.body.split.created.areaHa).toBeCloseTo(westHa, 2);
    expect(preview.body.splitError).toBeNull();

    // No rate entered: no cost (Pulse never fills one in)
    const noRate = await request(app).post('/api/farm-map/works/preview').set(as(owner)).send({ kind: 'fence', geometry: fence });
    expect(noRate.body.cost).toBeNull();
    // A line that doesn't cross the paddock can't split it, and says why
    const short = await request(app).post('/api/farm-map/works/preview').set(as(owner))
      .send({ kind: 'fence', geometry: { type: 'LineString', coordinates: [[LNG + 0.001, LAT + 0.001], [LNG + 0.001, LAT + 0.002]] }, splitsPastureId: paddockId });
    expect(short.body.split).toBeNull();
    expect(short.body.splitError).toMatch(/edge to the other/);
  });

  it('saves the plan; only owners and managers plan works, and a split needs a fence and a new name', async () => {
    const byWorker = await request(app).post('/api/farm-map/works').set(as(worker))
      .send({ kind: 'fence', geometry: fence, ratePerM: RATE });
    expect(byWorker.status).toBe(403);
    const race = await request(app).post('/api/farm-map/works').set(as(owner))
      .send({ kind: 'race', geometry: fence, splitsPastureId: paddockId, newPaddockName: 'TEST x' });
    expect(race.status).toBe(400);
    const unnamed = await request(app).post('/api/farm-map/works').set(as(owner))
      .send({ kind: 'fence', geometry: fence, splitsPastureId: paddockId });
    expect(unnamed.status).toBe(400);

    const saved = await request(app).post('/api/farm-map/works').set(as(owner)).send({
      kind: 'fence', name: 'TEST Works subdivision', geometry: fence, ratePerM: RATE, fenceType: 'TEST 8-wire',
      splitsPastureId: paddockId, newPaddockName: 'TEST Works West flat',
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    worksId = saved.body.id;
    expect(saved.body.status).toBe('planned');
    expect(saved.body.lengthM).toBeCloseTo(420, 1);
    expect(saved.body.cost).toBe(Math.round(saved.body.lengthM * RATE * 100) / 100);
    expect(saved.body.splitsPastureName).toBe('TEST Works Big flat');

    // The rate can be changed until it's built
    const changed = await request(app).patch(`/api/farm-map/works/${worksId}`).set(as(owner)).send({ ratePerM: 14 });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.cost).toBe(Math.round(changed.body.lengthM * 14 * 100) / 100);
    await request(app).patch(`/api/farm-map/works/${worksId}`).set(as(owner)).send({ ratePerM: RATE });

    const list = await request(app).get('/api/farm-map/works').set(as(viewer));
    expect(list.body.map((w: any) => w.id)).toEqual([worksId]);
  });

  it('becomes a job pinned halfway along the fence, in the paddock it splits', async () => {
    const made = await request(app).post(`/api/farm-map/works/${worksId}/job`).set(as(owner)).send({});
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    jobId = made.body.jobId;
    expect(made.body.works.status).toBe('scheduled');
    const job = await one(sql`SELECT title, description, pasture_id, latitude::float AS lat, longitude::float AS lng FROM jobs WHERE id = ${jobId}`);
    expect(job.title).toBe('Build fence: TEST Works subdivision');
    expect(job.pasture_id).toBe(paddockId);
    expect(job.lng).toBeCloseTo(FENCE_X, 6);
    expect(job.lat).toBeCloseTo((fence.coordinates[0][1] + fence.coordinates[1][1]) / 2, 5);
    expect(job.description).toContain('$12.50/m');
    expect(job.description).toContain('TEST Works West flat');

    const again = await request(app).post(`/api/farm-map/works/${worksId}/job`).set(as(owner)).send({});
    expect(again.status).toBe(409);
  });

  it('marking the job done puts the fence on the map and splits the paddock, keeping its history', async () => {
    const done = await request(app).post(`/api/jobs/${jobId}/complete`).set(as(owner)).send({ note: 'TEST built' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);

    const works = await request(app).get(`/api/farm-map/works/${worksId}`).set(as(owner));
    expect(works.body.status).toBe('done');
    expect(works.body.result.splitError).toBeUndefined();
    expect(works.body.result.split.kept.areaHa).toBeCloseTo(eastHa, 2);
    expect(works.body.result.split.created.areaHa).toBeCloseTo(westHa, 2);

    const map = await request(app).get('/api/farm-map').set(as(owner));
    const west = map.body.paddocks.find((p: any) => p.name === 'TEST Works West flat');
    const big = map.body.paddocks.find((p: any) => p.id === paddockId);
    expect(west.areaHa).toBeCloseTo(westHa, 2);
    expect(big.areaHa).toBeCloseTo(eastHa, 2);
    expect(big.versions).toBe(2); // the old outline is kept
    const built = map.body.features.find((f: any) => f.id === works.body.featureId);
    expect(map.body.layers.find((l: any) => l.id === built.layerId).key).toBe('fences');
    expect(built.properties.fenceType).toBe('TEST 8-wire');
    expect(built.lengthM).toBeCloseTo(420, 0);

    // Done again: nothing is split twice
    const twice = await request(app).patch(`/api/jobs/${jobId}`).set(as(owner)).send({ status: 'completed' });
    expect(twice.status).toBeLessThan(300);
    const count = await one(sql`SELECT count(*)::int AS n FROM pastures WHERE farm_id = ${farmId} AND deleted_at IS NULL`);
    expect(count.n).toBe(3);
  });

  it('keeps a split that could not be made, to try again', async () => {
    const line = { type: 'LineString', coordinates: [[LNG + W + 0.0025, LAT - 0.0001], [LNG + W + 0.0025, LAT + H + 0.0001]] };
    const saved = await request(app).post('/api/farm-map/works').set(as(owner))
      .send({ kind: 'fence', geometry: line, splitsPastureId: secondId, newPaddockName: 'TEST Works Creek east' });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    const made = await request(app).post(`/api/farm-map/works/${saved.body.id}/job`).set(as(owner)).send({});
    const layers = (await request(app).get('/api/farm-map').set(as(owner))).body.layers;
    const paddocksLayer = layers.find((l: any) => l.key === 'paddocks');
    await request(app).patch(`/api/farm-map/layers/${paddocksLayer.id}`).set(as(owner)).send({ locked: true });

    await request(app).post(`/api/jobs/${made.body.jobId}/complete`).set(as(owner)).send({});
    const after = await request(app).get(`/api/farm-map/works/${saved.body.id}`).set(as(owner));
    expect(after.body.status).toBe('done');
    expect(after.body.result.splitError).toMatch(/locked/);

    await request(app).patch(`/api/farm-map/layers/${paddocksLayer.id}`).set(as(owner)).send({ locked: false });
    const retried = await request(app).post(`/api/farm-map/works/${saved.body.id}/split`).set(as(owner)).send({});
    expect(retried.status, JSON.stringify(retried.body)).toBe(200);
    expect(retried.body.result.split.created.name).toBe('TEST Works Creek east');
    expect(retried.body.result.splitError).toBeUndefined();
  });

  it("another farm can't see, use or link to this farm's works", async () => {
    expect((await request(app).get(`/api/farm-map/works/${worksId}`).set(as(other))).status).toBe(404);
    expect((await request(app).get('/api/farm-map/works').set(as(other))).body).toEqual([]);
    expect((await request(app).post(`/api/farm-map/works/${worksId}/job`).set(as(other)).send({})).status).toBe(404);
    expect((await request(app).delete(`/api/farm-map/works/${worksId}`).set(as(other))).status).toBe(404);
    const preview = await request(app).post('/api/farm-map/works/preview').set(as(other))
      .send({ kind: 'fence', geometry: fence, splitsPastureId: secondId });
    expect(preview.status).toBe(404);
    const planOnA = await request(app).post('/api/farm-map/works').set(as(other))
      .send({ kind: 'fence', geometry: fence, splitsPastureId: secondId, newPaddockName: 'TEST x' });
    expect(planOnA.status).toBe(404);
    // The database refuses a link to another farm's paddock or job, whatever the app does
    await expect(systemDb.execute(sql`
      INSERT INTO capital_works (farm_id, kind, geom, length_m, splits_pasture_id)
      VALUES (${otherFarm}, 'fence', ST_GeomFromGeoJSON(${JSON.stringify(fence)})::geography, 420, ${secondId})`)).rejects.toThrow();
    await expect(systemDb.execute(sql`
      INSERT INTO capital_works (farm_id, kind, geom, length_m, job_id)
      VALUES (${otherFarm}, 'fence', ST_GeomFromGeoJSON(${JSON.stringify(fence)})::geography, 420, ${jobId})`)).rejects.toThrow();
  });
});
