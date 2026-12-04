// Animals arriving and leaving (build guide A2).
//
// Builds the real API in-process against the database in .env with two TEST farms. A TEST herd of
// 12 mixed-age cows opens the season. Checks: animals are found by group, typed cow numbers and
// scanned tags; selling 10 of them to a TEST NAIT number updates the register, the season's stock
// tally (one movement of 10) and the NAIT queue (10 actions, pending) in one save, and saving it
// again counts nothing twice; an animal that has already gone can't leave again; a death needs its
// cause and is recorded by a worker; a purchase adds new animals with a NAIT action each and the
// NAIT check shows them waiting to send; another farm sees and changes none of it. TEST rows are
// removed at the end. Needs DATABASE_URL and JWT_SECRET; skipped without them.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
// Fictional TEST NAIT numbers
const BUYER_NAIT = 'TEST-9000001';
const SELLER_NAIT = 'TEST-9000002';
// Yesterday on the farm's clock (NZ), inside the season that's open today
const yesterday = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date(Date.now() - 86_400_000));

describe.skipIf(!live)('animals arriving and leaving', { timeout: 60_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', worker = '', other = '';
  let farmId = '', otherFarm = '';
  let group = '';
  const cows: { id: string; visualId: string; eid: string }[] = [];

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const rows = async (q: any) => ((await systemDb.execute(q)) as any).rows;
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const post = (path: string, body: any, token = owner) => request(app).post(`/api/animal-events${path}`).set(as(token)).send(body);
  const mac = async () => (await request(app).get('/api/stock-recon').set(as(owner))).body.classes.find((c: any) => c.stockClass === 'Mixed-age cows');

  async function member(farm: string, role: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const id = (await one(sql`INSERT INTO users (name, email, password)
      VALUES (${`TEST Events ${role}`}, ${`test-events-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return generateToken({ userId: id, farmId: farm, role, name: `TEST Events ${role}` } as any);
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Events Farm A') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Events Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    owner = await member(farmId, 'owner');
    worker = await member(farmId, 'worker');
    other = await member(otherFarm, 'owner');
    for (let i = 1; i <= 12; i++) {
      const visualId = `T${100 + i}`, eid = `982 0000${String(i).padStart(8, '0')}`;
      const a = await one(sql`INSERT INTO animals (farm_id, visual_id, eid, sex, date_of_birth, status)
        VALUES (${farmId}, ${visualId}, ${eid}, 'female', '2020-08-01', 'active') RETURNING id`);
      cows.push({ id: a.id, visualId, eid });
    }
    group = (await one(sql`INSERT INTO animal_groups (farm_id, name) VALUES (${farmId}, 'TEST cull cows') RETURNING id`)).id;
    for (const c of cows.slice(0, 5)) await systemDb.execute(sql`INSERT INTO animal_group_members (group_id, animal_id) VALUES (${group}, ${c.id})`);
    const start = await request(app).get('/api/stock-recon').set(as(owner));
    const s = await request(app).post('/api/stock-recon/seasons').set(as(owner))
      .send({ startsOn: start.body.start.choices[0].startsOn, opening: { 'Mixed-age cows': 12 } });
    expect(s.status, JSON.stringify(s.body)).toBe(201);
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

  it('finds animals by group, typed cow numbers and scanned tags, and lists what it can’t find', async () => {
    const res = await post('/resolve', { groupId: group, numbers: ['t106', ' T107 ', cows[7].eid.replace(/ /g, ''), 'T999'] });
    expect(res.status).toBe(200);
    expect(res.body.animals.map((a: any) => a.visualId).sort()).toEqual(['T101', 'T102', 'T103', 'T104', 'T105', 'T106', 'T107', 'T108']);
    expect(res.body.notFound).toEqual(['T999']);
    // Each with its class today, so a scanned stocktake can count one class
    expect(new Set(res.body.animals.map((a: any) => a.stockClass))).toEqual(new Set(['Mixed-age cows']));
  });

  it('selling 10 animals to a TEST NAIT number updates the register, the tally and the NAIT queue in one save', async () => {
    const before = await mac();
    expect(before.closing).toBe(12);
    const ten = cows.slice(0, 10).map(c => c.id);
    const sale = { kind: 'sale', date: yesterday, animalIds: ten, otherParty: 'TEST Buyer Ltd', otherPartyNait: BUYER_NAIT, asdNumber: 'TEST-ASD-1' };
    const res = await post('/departures', sale);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ recorded: 10, alreadyRecorded: 0, naitQueued: 10 });

    // The register
    const register = await rows(sql`SELECT status, removal_fate, date_removed::text AS d FROM animals WHERE farm_id = ${farmId} AND id = ANY(${sql.raw(`ARRAY['${ten.join("','")}']::uuid[]`)})`);
    expect(register.every((r: any) => r.status === 'sold' && r.removal_fate === 'Sold' && r.d === yesterday)).toBe(true);
    // The tally: one movement of 10, with the buyer and its NAIT number
    const after = await mac();
    expect(after.byType.sale).toBe(10);
    expect(after.closing).toBe(2);
    const view = (await request(app).get('/api/stock-recon').set(as(owner))).body;
    const movement = view.movements.find((m: any) => m.id === res.body.movementId);
    expect(movement).toMatchObject({ type: 'sale', otherParty: 'TEST Buyer Ltd', otherPartyNait: BUYER_NAIT, asdNumber: 'TEST-ASD-1' });
    expect(movement.lines.reduce((s: number, l: any) => s + l.quantity, 0)).toBe(10);
    // The NAIT queue: one action per animal, waiting to send (Pulse can't send to NAIT yet)
    const queue = await rows(sql`SELECT action_type, status, payload FROM nait_queue WHERE farm_id = ${farmId}`);
    expect(queue).toHaveLength(10);
    expect(queue.every((q: any) => q.action_type === 'transfer_out' && q.status === 'pending' && q.payload.otherPartyNait === BUYER_NAIT && q.payload.date === yesterday)).toBe(true);

    // Saving it again counts nothing twice
    const again = await post('/departures', sale);
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.body).toMatchObject({ recorded: 0, alreadyRecorded: 10, naitQueued: 0 });
    expect((await mac()).byType.sale).toBe(10);
    expect((await mac()).closing).toBe(2);
    expect((await one(sql`SELECT count(*)::int AS n FROM nait_queue WHERE farm_id = ${farmId}`)).n).toBe(10);
  });

  it('an animal that has gone can’t leave again another way, and the other party’s NAIT number is needed', async () => {
    const res = await post('/departures', { kind: 'works', date: yesterday, animalIds: [cows[0].id], otherPartyNait: 'TEST-9000003' });
    expect(res.status).toBe(409);
    expect(res.body.details[0]).toMatchObject({ animal: 'T101', how: 'Sold' });
    const noNait = await post('/departures', { kind: 'sale', date: yesterday, animalIds: [cows[10].id] });
    expect(noNait.status).toBe(400);
    expect(noNait.body.error).toMatch(/NAIT number/);
    const future = await post('/departures', { kind: 'sale', date: '2099-01-01', animalIds: [cows[10].id], otherPartyNait: BUYER_NAIT });
    expect(future.status).toBe(400);
  });

  it('a death needs its cause; a worker can record it, but not a sale', async () => {
    expect((await post('/departures', { kind: 'sale', date: yesterday, animalIds: [cows[10].id], otherPartyNait: BUYER_NAIT }, worker)).status).toBe(403);
    expect((await post('/departures', { kind: 'death', date: yesterday, animalIds: [cows[10].id] }, worker)).status).toBe(400);
    const res = await post('/departures', { kind: 'death', date: yesterday, animalIds: [cows[10].id], cause: 'injury', causeDetails: 'TEST fell in a drain' }, worker);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const m = await one(sql`SELECT cause, cause_details FROM mortality_records WHERE animal_id = ${cows[10].id}`);
    expect(m).toMatchObject({ cause: 'injury', cause_details: 'TEST fell in a drain' });
    const q = await one(sql`SELECT action_type, payload FROM nait_queue WHERE animal_id = ${cows[10].id}`);
    expect(q.action_type).toBe('death');
    expect(q.payload.cause).toBe('injury');
    expect((await mac()).byType.death).toBe(1);
  });

  it('a purchase adds new animals, each with a NAIT action, once; tags already in the register are refused', async () => {
    const buy = {
      kind: 'purchase', date: yesterday, otherParty: 'TEST Seller', otherPartyNait: SELLER_NAIT, asdNumber: 'TEST-ASD-2',
      animals: [
        { eid: '982 000099990001', visualId: 'T201', stockClass: 'Mixed-age cows' },
        { eid: '982 000099990002', visualId: 'T202', sex: 'female', dateOfBirth: '2021-08-10' },
        { lifetimeId: 'TEST-LID-3', visualId: 'T203', stockClass: 'Mixed-age cows' },
      ],
    };
    const res = await post('/arrivals', buy);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ recorded: 3, naitQueued: 3 });
    expect((await mac()).byType.purchase).toBe(3);
    const again = await post('/arrivals', buy);
    expect(again.body).toMatchObject({ recorded: 0, alreadyRecorded: 3, naitQueued: 0 });
    expect((await mac()).byType.purchase).toBe(3);
    expect((await one(sql`SELECT count(*)::int AS n FROM animals WHERE farm_id = ${farmId} AND visual_id LIKE 'T20%'`)).n).toBe(3);

    const clash = await post('/arrivals', { ...buy, date: yesterday, animals: [{ eid: cows[11].eid, visualId: 'T301' }] });
    expect(clash.status).toBe(409);
    expect(clash.body.details[0]).toMatchObject({ animal: 'T112', problem: 'Already on the farm' });
    expect((await post('/arrivals', { ...buy, animals: [{ sex: 'female' }] })).status).toBe(400);

    // The NAIT check: the arrivals are waiting to send, not missing
    const nait = (await request(app).get('/api/stock-recon/nait').set(as(owner))).body;
    const bought = nait.movements.missing.filter((m: any) => m.type === 'purchase');
    expect(bought).toHaveLength(3);
    expect(bought.every((m: any) => m.naitStatus === 'waiting to send')).toBe(true);
    // The death too
    expect(nait.movements.missing.find((m: any) => m.type === 'death')).toMatchObject({ animal: 'T111', naitStatus: 'waiting to send' });
  });

  it('another farm sees and changes none of it', async () => {
    const res = await post('/resolve', { numbers: ['T112', cows[11].eid], groupId: null }, other);
    expect(res.body.animals).toEqual([]);
    expect((await post('/resolve', { groupId: group }, other)).status).toBe(404);
    expect((await post('/departures', { kind: 'sale', date: yesterday, animalIds: [cows[11].id], otherPartyNait: BUYER_NAIT }, other)).status).toBe(404);
    expect((await one(sql`SELECT status FROM animals WHERE id = ${cows[11].id}`)).status).toBe('active');
  });
});
