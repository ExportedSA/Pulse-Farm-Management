// Mob moves and grazing history (build guide A4).
//
// Builds the real API in-process against the database in .env with two TEST farms. A TEST mob of 40
// heifers (head count entered) and a TEST mob of 3 tagged cows are moved between three TEST
// paddocks. Checks: each move closes the stay before it and opens one with the head count and class;
// the paddock's grazing record and the mob's history show the stays with days and animal grazing
// days worked out by hand; tagged animals move with their mob; a backdated move is kept in order and
// one before the last move is refused; the last move can be undone; a repeat of the same offline save
// (Idempotency-Key) doesn't move the mob twice; the map layer shows the paddock being grazed; the
// mob check against the stock tally is the same before and after; another farm sees and moves none
// of it. TEST rows are removed at the end. Needs DATABASE_URL and JWT_SECRET; skipped without them.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;

const LNG = 175.5101, LAT = -37.9001, D = 0.003;
const box = (x: number) => ({ type: 'Polygon', coordinates: [[[x, LAT], [x + D, LAT], [x + D, LAT + D], [x, LAT + D], [x, LAT]]] });
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

describe.skipIf(!live)('mob moves and grazing history', { timeout: 60_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', worker = '', viewer = '', other = '';
  let farmId = '', otherFarm = '';
  let heifers = '', cows = '';
  const cowIds: string[] = [];
  const pdk: string[] = [];

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string, key?: string) => ({ Authorization: `Bearer ${token}`, ...(key ? { 'Idempotency-Key': key } : {}) });
  const move = (mob: string, to: string, movedAt?: string, token = owner, key?: string) =>
    request(app).post(`/api/mob-moves/${mob}/move`).set(as(token, key)).send({ toPastureId: to, ...(movedAt ? { movedAt } : {}) });

  async function member(farm: string, role: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const id = (await one(sql`INSERT INTO users (name, email, password)
      VALUES (${`TEST Mob ${role}`}, ${`test-mob-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return generateToken({ userId: id, farmId: farm, role, name: `TEST Mob ${role}` } as any);
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Mob Farm A') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Mob Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    owner = await member(farmId, 'owner');
    worker = await member(farmId, 'worker');
    viewer = await member(farmId, 'viewer');
    other = await member(otherFarm, 'owner');
    for (let i = 0; i < 3; i++) {
      const p = await request(app).post('/api/farm-map/paddocks').set(as(owner)).send({ name: `TEST Mob ${i + 1}`, geometry: box(LNG + i * D) });
      expect(p.status, JSON.stringify(p.body)).toBe(201);
      pdk.push(p.body.id);
    }
    heifers = (await one(sql`INSERT INTO animal_groups (farm_id, name, is_mob, stock_class, head_count)
      VALUES (${farmId}, 'TEST heifers', true, 'Rising one-year heifers', 40) RETURNING id`)).id;
    cows = (await one(sql`INSERT INTO animal_groups (farm_id, name, is_mob, stock_class)
      VALUES (${farmId}, 'TEST cows', true, 'Mixed-age cows') RETURNING id`)).id;
    for (let i = 0; i < 3; i++) {
      const a = (await one(sql`INSERT INTO animals (farm_id, name, status) VALUES (${farmId}, ${`TEST cow ${i + 1}`}, 'active') RETURNING id`)).id;
      cowIds.push(a);
      await systemDb.execute(sql`INSERT INTO animal_group_members (group_id, animal_id) VALUES (${cows}, ${a})`);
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

  let mobCheckBefore: any;

  it('the farm’s mobs, with their head counts, before any move', async () => {
    // The mob check against the stock tally, before anything moves
    const start = await request(app).get('/api/stock-recon').set(as(owner));
    expect(start.status).toBe(200);
    const s = await request(app).post('/api/stock-recon/seasons').set(as(owner))
      .send({ startsOn: start.body.start.choices[0].startsOn, opening: { 'Rising one-year heifers': 40, 'Mixed-age cows': 3 } });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
    mobCheckBefore = (await request(app).get('/api/stock-recon').set(as(owner))).body.checks.mobCheck;
    expect(mobCheckBefore.classes.every((c: any) => c.difference === 0)).toBe(true);

    const res = await request(app).get('/api/mob-moves').set(as(owner));
    expect(res.status).toBe(200);
    const byName = Object.fromEntries(res.body.map((m: any) => [m.name, m]));
    expect(byName['TEST heifers']).toMatchObject({ head: 40, tagged: 0, stockClass: 'Rising one-year heifers', pastureId: null, inSince: null });
    expect(byName['TEST cows']).toMatchObject({ head: 3, tagged: 3, pastureId: null });
  });

  it('moving a mob twice: stays with dates in and out, head count and class; the grazing record and history', async () => {
    const t1 = hoursAgo(72), t2 = hoursAgo(24);
    const first = await move(heifers, pdk[0], t1, worker); // a worker can move mobs
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(first.body).toMatchObject({ head: 40, from: null, to: { id: pdk[0] } });
    const second = await move(heifers, pdk[1], t2);
    expect(second.status, JSON.stringify(second.body)).toBe(201);
    expect(second.body.from).toBe(pdk[0]);

    // Paddock 1: in 72 h ago, out 24 h ago: 2 days, 40 × 2 = 80 animal grazing days
    const p1 = await request(app).get(`/api/mob-moves/paddocks/${pdk[0]}`).set(as(owner));
    expect(p1.status).toBe(200);
    expect(p1.body.stays).toHaveLength(1);
    expect(p1.body.stays[0]).toMatchObject({ mob: 'TEST heifers', head: 40, stockClass: 'Rising one-year heifers', in: t1, out: t2, days: 2, animalDays: 80, last: false });
    expect(p1.body.grazingNow).toEqual([]);
    expect(p1.body.lastOut).toBe(t2);

    // Paddock 2: in now, about 1 day so far
    const p2 = await request(app).get(`/api/mob-moves/paddocks/${pdk[1]}`).set(as(viewer)); // anyone on the farm can see it
    expect(p2.body.stays[0]).toMatchObject({ in: t2, out: null, days: 1, last: true });
    expect(p2.body.grazingNow).toEqual([{ mob: 'TEST heifers', head: 40, since: t2 }]);

    // The mob's history, latest first
    const h = await request(app).get(`/api/mob-moves/${heifers}/history`).set(as(owner));
    expect(h.status).toBe(200);
    expect(h.body.stays.map((s: any) => [s.pastureId, s.in, s.out])).toEqual([[pdk[1], t2, null], [pdk[0], t1, t2]]);

    const mobs = (await request(app).get('/api/mob-moves').set(as(owner))).body;
    expect(mobs.find((m: any) => m.id === heifers)).toMatchObject({ pastureId: pdk[1], pastureName: 'TEST Mob 2', inSince: t2 });
  });

  it('only the farm’s staff move mobs, and a move is never before the last one or into the same paddock', async () => {
    expect((await move(heifers, pdk[2], undefined, viewer)).status).toBe(403);
    const before = await move(heifers, pdk[2], hoursAgo(48));
    expect(before.status).toBe(409);
    expect(before.body.error).toMatch(/can’t be before/);
    expect((await move(heifers, pdk[1])).status).toBe(409);
    expect((await move(heifers, pdk[2], new Date(Date.now() + 3_600_000).toISOString())).status).toBe(400);
  });

  it('tagged animals move with their mob, each with its own row, counted once on the map', async () => {
    const res = await move(cows, pdk[2], hoursAgo(5));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ head: 3, animalsMoved: 3 });
    const at = ((await systemDb.execute(sql`SELECT current_pasture_id FROM animals WHERE id = ANY(${sql.raw(`ARRAY['${cowIds.join("','")}']::uuid[]`)})`)) as any).rows;
    expect(at.every((r: any) => r.current_pasture_id === pdk[2])).toBe(true);
    const rows = await one(sql`SELECT count(*)::int AS n FROM pasture_movements WHERE stay_id = ${res.body.stay.id}`);
    expect(rows.n).toBe(3);

    const grazed = await request(app).get('/api/farm-map/dashboard/grazed').set(as(owner));
    const v = (id: string) => grazed.body.values.find((x: any) => x.pastureId === id);
    expect(v(pdk[2])).toMatchObject({ state: 'grazing' });
    expect(v(pdk[2]).detail).toMatch(/3 animals/); // the mob's 3, not 6
    expect(v(pdk[1]).detail).toMatch(/40 animals/);
    expect(v(pdk[0])).toMatchObject({ value: 1 }); // the heifers left a day ago
  });

  it('the last move can be undone, putting the mob and its animals back', async () => {
    const third = await move(cows, pdk[0]);
    expect(third.status).toBe(201);
    const earlier = (await request(app).get(`/api/mob-moves/${cows}/history`).set(as(owner))).body.stays[1];
    expect((await request(app).delete(`/api/mob-moves/stays/${earlier.id}`).set(as(owner))).status).toBe(409);
    const undo = await request(app).delete(`/api/mob-moves/stays/${third.body.stay.id}`).set(as(owner));
    expect(undo.status, JSON.stringify(undo.body)).toBe(200);
    expect(undo.body.backIn).toBe(pdk[2]);
    const h = (await request(app).get(`/api/mob-moves/${cows}/history`).set(as(owner))).body;
    expect(h.stays).toHaveLength(1);
    expect(h.stays[0]).toMatchObject({ pastureId: pdk[2], out: null });
    const a = await one(sql`SELECT current_pasture_id FROM animals WHERE id = ${cowIds[0]}`);
    expect(a.current_pasture_id).toBe(pdk[2]);
  });

  it('a move saved offline and sent twice (same request id) moves the mob once', async () => {
    const key = `test-mob-${Date.now()}`;
    const at = hoursAgo(1);
    const a = await move(cows, pdk[1], at, owner, key);
    const b = await move(cows, pdk[1], at, owner, key);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.body.stay.id).toBe(a.body.stay.id);
    const h = (await request(app).get(`/api/mob-moves/${cows}/history`).set(as(owner))).body;
    expect(h.stays).toHaveLength(2);
  });

  it('mob counts still reconcile with their classes after the moves', async () => {
    const after = (await request(app).get('/api/stock-recon').set(as(owner))).body.checks.mobCheck;
    expect(after).toEqual(mobCheckBefore);
  });

  it('another farm sees and moves none of it', async () => {
    expect((await request(app).get('/api/mob-moves').set(as(other))).body).toEqual([]);
    expect((await request(app).get(`/api/mob-moves/${heifers}/history`).set(as(other))).status).toBe(404);
    expect((await request(app).get(`/api/mob-moves/paddocks/${pdk[0]}`).set(as(other))).status).toBe(404);
    expect((await move(heifers, pdk[0], undefined, other)).status).toBe(404);
    const stay = (await request(app).get(`/api/mob-moves/${heifers}/history`).set(as(owner))).body.stays[0];
    expect((await request(app).delete(`/api/mob-moves/stays/${stay.id}`).set(as(other))).status).toBe(404);
    // Its own mob into this farm's paddock: refused
    const theirs = (await one(sql`INSERT INTO animal_groups (farm_id, name, is_mob) VALUES (${otherFarm}, 'TEST theirs', true) RETURNING id`)).id;
    expect((await move(theirs, pdk[0], undefined, other)).status).toBe(404);
  });
});
