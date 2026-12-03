// Farm assets on the map (build guide M1).
//
// Builds the real API in-process against the database in .env with two TEST farms, and checks that:
// a trough, a water line and the rest are map features with an asset type, drawn with a shape that
// suits them; a machine can be put on the map; a job made from the trough is pinned at the trough,
// in its paddock, and listed on the trough (and once done, in its maintenance history); a job made
// from the tractor is pinned at the tractor; an asset has photos and one chat channel; and another
// farm can't see, link to or move any of it. Files go to a temporary folder, removed at the end with
// the TEST rows.
// Needs DATABASE_URL and JWT_SECRET; skipped without them.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;

// A fictional paddock (a 200 m square) and points in and around it
const LNG = 175.2801, LAT = -37.7801, D = 0.002;
const paddock = { type: 'Polygon', coordinates: [[[LNG, LAT], [LNG + D, LAT], [LNG + D, LAT + D], [LNG, LAT + D], [LNG, LAT]]] };
const troughAt = [LNG + 0.0007, LAT + 0.0009];
const tractorAt = { lat: -37.7786, lng: 175.2813 };

describe.skipIf(!live)('farm assets on the map', () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let uploads = '';
  const savedEnv = { UPLOADS_DIR: process.env.UPLOADS_DIR, S3_BUCKET_NAME: process.env.S3_BUCKET_NAME };
  let owner = '', worker = '', viewer = '', other = '';
  let farmId = '', paddockId = '', troughId = '', tractorId = '', otherTractorId = '';

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function member(farm: string, role: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const id = (await one(sql`INSERT INTO users (name, email, password)
      VALUES (${`TEST Assets ${role}`}, ${`test-assets-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return generateToken({ userId: id, farmId: farm, role, name: `TEST Assets ${role}` } as any);
  }

  beforeAll(async () => {
    uploads = mkdtempSync(path.join(tmpdir(), 'pulse-test-uploads-'));
    process.env.UPLOADS_DIR = uploads;
    delete process.env.S3_BUCKET_NAME;

    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Assets Farm A') RETURNING id`)).id;
    const otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Assets Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    owner = await member(farmId, 'owner');
    worker = await member(farmId, 'worker');
    viewer = await member(farmId, 'viewer');
    other = await member(otherFarm, 'owner');
    tractorId = (await one(sql`INSERT INTO equipment (farm_id, name, type) VALUES (${farmId}, 'TEST Tractor', 'Tractor') RETURNING id`)).id;
    otherTractorId = (await one(sql`INSERT INTO equipment (farm_id, name, type) VALUES (${otherFarm}, 'TEST Other tractor', 'Tractor') RETURNING id`)).id;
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
    if (uploads) rmSync(uploads, { recursive: true, force: true });
    for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }, 120_000);

  it('adds a trough and a water line, each drawn with a shape that suits it', async () => {
    const p = await request(app).post('/api/farm-map/paddocks').set(as(owner)).send({ name: 'TEST Assets paddock', geometry: paddock });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    paddockId = p.body.id;

    const trough = await request(app).post('/api/farm-map/assets').set(as(owner))
      .send({ assetType: 'trough', kind: 'point', name: 'TEST Trough 1', geometry: { type: 'Point', coordinates: troughAt } });
    expect(trough.status, JSON.stringify(trough.body)).toBe(201);
    troughId = trough.body.id;

    const line = await request(app).post('/api/farm-map/assets').set(as(owner))
      .send({ assetType: 'water_line', kind: 'line', geometry: { type: 'LineString', coordinates: [[LNG, LAT], [LNG + D, LAT + D]] } });
    expect(line.status, JSON.stringify(line.body)).toBe(201);

    // A trough is a point, and only known kinds of asset are taken
    const troughLine = await request(app).post('/api/farm-map/assets').set(as(owner))
      .send({ assetType: 'trough', kind: 'line', geometry: { type: 'LineString', coordinates: [[LNG, LAT], [LNG + D, LAT]] } });
    expect(troughLine.status).toBe(400);
    const unknown = await request(app).post('/api/farm-map/assets').set(as(owner))
      .send({ assetType: 'silo', kind: 'point', geometry: { type: 'Point', coordinates: troughAt } });
    expect(unknown.status).toBe(400);
    // Workers don't change the map
    const byWorker = await request(app).post('/api/farm-map/assets').set(as(worker))
      .send({ assetType: 'gate', kind: 'point', geometry: { type: 'Point', coordinates: troughAt } });
    expect(byWorker.status).toBe(403);

    const map = await request(app).get('/api/farm-map').set(as(worker));
    expect(map.status).toBe(200);
    const assets = map.body.features.filter((f: any) => f.assetType);
    expect(assets.map((f: any) => [f.assetType, f.name]).sort()).toEqual([['trough', 'TEST Trough 1'], ['water_line', 'Water line']]);
    const layer = map.body.layers.find((l: any) => l.key === 'assets');
    expect(assets.every((f: any) => f.layerId === layer.id)).toBe(true);
  }, 60_000);

  it('puts the tractor on the map; staff can move it, viewers cannot', async () => {
    expect((await request(app).put(`/api/farm-map/equipment/${tractorId}/location`).set(as(viewer)).send(tractorAt)).status).toBe(403);
    const moved = await request(app).put(`/api/farm-map/equipment/${tractorId}/location`).set(as(worker)).send(tractorAt);
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    const map = await request(app).get('/api/farm-map').set(as(owner));
    expect(map.body.equipment).toHaveLength(1);
    expect(map.body.equipment[0]).toMatchObject({ id: tractorId, name: 'TEST Tractor', lat: tractorAt.lat, lng: tractorAt.lng });
  });

  it('pins a job made from the trough at the trough, in its paddock, and lists it on the trough', async () => {
    const job = await request(app).post('/api/jobs').set(as(owner)).send({ title: 'TEST Clean trough', mapFeatureId: troughId });
    expect(job.status, JSON.stringify(job.body)).toBe(201);
    expect(job.body).toMatchObject({ mapFeatureId: troughId, pastureId: paddockId, location: 'TEST Trough 1' });
    expect(job.body.longitude).toBeCloseTo(troughAt[0], 6);
    expect(job.body.latitude).toBeCloseTo(troughAt[1], 6);

    let detail = await request(app).get(`/api/farm-map/assets/${troughId}`).set(as(worker));
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body).toMatchObject({ assetType: 'trough', label: 'Trough', name: 'TEST Trough 1', channelId: null });
    expect(detail.body.jobs.map((j: any) => j.title)).toEqual(['TEST Clean trough']);
    expect(detail.body.maintenance).toEqual([]);

    // Done: it moves to the trough's maintenance history
    const done = await request(app).post(`/api/jobs/${job.body.id}/complete`).set(as(owner)).send({ note: 'TEST scrubbed out' });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    detail = await request(app).get(`/api/farm-map/assets/${troughId}`).set(as(worker));
    expect(detail.body.jobs).toEqual([]);
    expect(detail.body.maintenance).toMatchObject([{ title: 'TEST Clean trough', completionNote: 'TEST scrubbed out' }]);
  }, 60_000);

  it('pins a job made from the tractor at the tractor, and shows it with its service history', async () => {
    await systemDb.execute(sql`INSERT INTO equipment_service_history (equipment_id, service_date, service_type)
      VALUES (${tractorId}, '2026-11-01', 'TEST Oil change')`);
    const job = await request(app).post('/api/jobs').set(as(owner)).send({ title: 'TEST Check tyres', equipmentId: tractorId });
    expect(job.status, JSON.stringify(job.body)).toBe(201);
    expect(job.body).toMatchObject({ equipmentId: tractorId, latitude: tractorAt.lat, longitude: tractorAt.lng, pastureId: paddockId });
    const detail = await request(app).get(`/api/farm-map/equipment/${tractorId}`).set(as(owner));
    expect(detail.status, JSON.stringify(detail.body)).toBe(200);
    expect(detail.body.jobs.map((j: any) => j.title)).toEqual(['TEST Check tyres']);
    expect(detail.body.service).toMatchObject([{ serviceDate: '2026-11-01', serviceType: 'TEST Oil change' }]);
  }, 60_000);

  it('keeps photos on an asset, and gives it one chat channel', async () => {
    const photo = await request(app).post(`/api/farm-map/assets/${troughId}/photos`).set(as(worker))
      .attach('files', Buffer.from('TEST photo bytes'), { filename: 'trough.jpg', contentType: 'image/jpeg' });
    expect(photo.status, JSON.stringify(photo.body)).toBe(201);
    const first = await request(app).post(`/api/farm-map/assets/${troughId}/chat`).set(as(worker));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const again = await request(app).post(`/api/farm-map/assets/${troughId}/chat`).set(as(owner));
    expect(again.body.channelId).toBe(first.body.channelId);
    const row = await one(sql`SELECT farm_id, context_type, name FROM chat_channels WHERE id = ${first.body.channelId}`);
    expect(row).toMatchObject({ farm_id: farmId, context_type: 'asset', name: 'Trough: TEST Trough 1' });
    const detail = await request(app).get(`/api/farm-map/assets/${troughId}`).set(as(worker));
    expect(detail.body.photos.map((p: any) => p.fileName)).toEqual(['trough.jpg']);
    expect(detail.body.channelId).toBe(first.body.channelId);
  }, 60_000);

  it("keeps another farm out of this farm's assets and machines", async () => {
    expect((await request(app).get(`/api/farm-map/assets/${troughId}`).set(as(other))).status).toBe(404);
    expect((await request(app).post(`/api/farm-map/assets/${troughId}/chat`).set(as(other))).status).toBe(404);
    expect((await request(app).post(`/api/farm-map/assets/${troughId}/photos`).set(as(other))
      .attach('files', Buffer.from('TEST'), { filename: 'x.jpg', contentType: 'image/jpeg' })).status).toBe(404);
    expect((await request(app).get(`/api/farm-map/equipment/${tractorId}`).set(as(other))).status).toBe(404);
    expect((await request(app).put(`/api/farm-map/equipment/${tractorId}/location`).set(as(other)).send({ lat: null })).status).toBe(404);
    expect((await request(app).post('/api/jobs').set(as(other)).send({ title: 'TEST sneaky', mapFeatureId: troughId })).status).toBe(400);
    expect((await request(app).post('/api/jobs').set(as(other)).send({ title: 'TEST sneaky', equipmentId: tractorId })).status).toBe(400);
    // Its own job can't be pointed at this farm's trough either
    const own = await request(app).post('/api/jobs').set(as(other)).send({ title: 'TEST Other job', equipmentId: otherTractorId });
    expect(own.status, JSON.stringify(own.body)).toBe(201);
    expect((await request(app).patch(`/api/jobs/${own.body.id}`).set(as(other)).send({ mapFeatureId: troughId })).status).toBe(400);
    const map = await request(app).get('/api/farm-map').set(as(other));
    expect(map.body.features.filter((f: any) => f.assetType)).toEqual([]);
    expect(map.body.equipment).toEqual([]);
    // Still where it was
    const row = await one(sql`SELECT latitude::float AS lat FROM equipment WHERE id = ${tractorId}`);
    expect(row.lat).toBe(tractorAt.lat);
  }, 60_000);
});
