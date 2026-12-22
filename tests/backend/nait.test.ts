// NAIT that sends itself (build guide C1), first step: the queue, its due dates, NAIT's files,
// "done in NAIT" with NAIT's reference, and the overdue alert.
//
// Builds the real API in-process against the database in .env with two TEST farms. Checks: a sale
// to a TEST NAIT number queues a sending movement due 2 days later (OSPRI: recorded within 48 hours);
// a calf born here is due 7 days after tagging, or 180 + 7 days after birth while untagged; the works
// is left to the processor and a death has no deadline; an overdue action alerts the owners and the
// person responsible once; the tag file is one column of 15-digit RFID numbers; marking done needs
// NAIT's reference and records the registration; a worker can't change it; animals queued by hand stay
// queued; another farm sees and changes none of it. TEST rows are removed at the end. Needs
// DATABASE_URL and JWT_SECRET; skipped without them.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { addDays } from '../../shared/nait-rules';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
// Fictional TEST NAIT numbers
const FARM_NAIT = 'TEST-NAIT-1';
const BUYER_NAIT = 'TEST-NAIT-2';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());

describe.skipIf(!live)('NAIT queue', { timeout: 60_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', worker = '', other = '';
  let ownerId = '', workerId = '';
  let farmId = '', otherFarm = '';
  const cows: { id: string; eid: string | null }[] = [];

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const queue = async (token = owner) => (await request(app).get('/api/nait/queue').set(as(token))).body;
  const itemFor = async (animalId: string, action: string) =>
    (await queue()).items.find((i: any) => i.animalId === animalId && i.action === action && i.status !== 'cancelled');

  async function member(farm: string, role: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const id = (await one(sql`INSERT INTO users (name, email, password)
      VALUES (${`TEST NAIT ${role}`}, ${`test-nait-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return { id, token: generateToken({ userId: id, farmId: farm, role, name: `TEST NAIT ${role}` } as any) };
  }
  async function cow(n: number, fields: { eid?: string | null; arrival?: string; dob?: string; startDate?: string } = {}) {
    const eid = fields.eid === undefined ? `982 0000${String(n).padStart(8, '0')}` : fields.eid;
    const a = await one(sql`INSERT INTO animals (farm_id, visual_id, eid, sex, date_of_birth, status, arrival, start_date)
      VALUES (${farmId}, ${`N${n}`}, ${eid}, 'female', ${fields.dob ?? '2020-08-01'}, 'active', ${fields.arrival ?? null}, ${fields.startDate ?? null}) RETURNING id`);
    cows.push({ id: a.id, eid });
    return a.id as string;
  }
  const leave = (kind: string, date: string, animalIds: string[], extra: Record<string, unknown> = {}) =>
    request(app).post('/api/animal-events/departures').set(as(owner)).send({ kind, date, animalIds, ...extra });

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name, nait_number) VALUES ('TEST NAIT Farm A', ${FARM_NAIT}) RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST NAIT Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    ({ id: ownerId, token: owner } = await member(farmId, 'owner'));
    ({ id: workerId, token: worker } = await member(farmId, 'worker'));
    ({ token: other } = await member(otherFarm, 'owner'));
    // Track from 60 days ago, so the TEST events below are inside it
    const r = await request(app).put('/api/nait/rules').set(as(owner)).send({ trackFrom: addDays(today, -60) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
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

  it('the deadlines come from OSPRI, with where each was read', async () => {
    const res = await request(app).get('/api/nait/rules').set(as(owner));
    expect(res.status).toBe(200);
    expect(res.body.rules).toMatchObject({ tagWithinDaysOfBirth: 180, registerWithinDaysOfTagging: 7, movementDaysAfter: 2, deathWithinDays: null, processorRecordsWorks: true });
    expect(res.body.sources.registering.url).toMatch(/^https:\/\/www\.ospri\.co\.nz\//);
    expect(res.body.sources.registering.quote).toContain('within 7 days');
    // A worker can read them but not change them
    expect((await request(app).put('/api/nait/rules').set(as(worker)).send({ movementDaysAfter: 9 })).status).toBe(403);
  });

  it('a sale to a TEST NAIT number queues a sending movement due 2 days later', async () => {
    const sold = await cow(1);
    const date = addDays(today, -1);
    const res = await leave('sale', date, [sold], { otherParty: 'TEST Buyer Ltd', otherPartyNait: BUYER_NAIT });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const item = await itemFor(sold, 'transfer_out');
    expect(item).toMatchObject({
      status: 'pending', event: 'sale', eventDate: date, dueOn: addDays(date, 2), overdue: false, daysLeft: 1,
      otherParty: 'TEST Buyer Ltd', otherPartyNait: BUYER_NAIT, rfid: '982000000000001',
    });
  });

  it('a calf born here is due 7 days after tagging, or 180 + 7 days after birth while untagged', async () => {
    const born = addDays(today, -10);
    const calf = await cow(2, { arrival: 'born', dob: born });
    expect(await itemFor(calf, 'register')).toMatchObject({ status: 'pending', dueOn: addDays(born, 187), basis: 'birth' });
    const tagged = addDays(today, -3);
    await systemDb.execute(sql`INSERT INTO animal_tag_history (farm_id, animal_id, tag_type, old_value, new_value, change_reason, change_date)
      VALUES (${farmId}, ${calf}, 'eid', NULL, ${cows.find(c => c.id === calf)!.eid}, 'initial', ${tagged})`);
    expect(await itemFor(calf, 'register')).toMatchObject({ dueOn: addDays(tagged, 7), basis: 'tagged', daysLeft: 4 });
  });

  it('the works is left to the processor and a death has no deadline', async () => {
    const works = await cow(3);
    const died = await cow(4);
    expect((await leave('works', addDays(today, -2), [works], { otherParty: 'TEST Processor', otherPartyNait: 'TEST-NAIT-3' })).status).toBe(201);
    expect((await leave('death', addDays(today, -2), [died], { cause: 'injury' })).status).toBe(201);
    expect(await itemFor(works, 'transfer_out')).toMatchObject({ status: 'by_processor', dueOn: null });
    expect(await itemFor(died, 'death')).toMatchObject({ status: 'pending', dueOn: null, overdue: false });
  });

  it('an overdue action alerts the owners and the person responsible, once', async () => {
    const late = await cow(5);
    const date = addDays(today, -10);
    expect((await leave('sale', date, [late], { otherParty: 'TEST Buyer Ltd', otherPartyNait: BUYER_NAIT })).status).toBe(201);
    const item = await itemFor(late, 'transfer_out');
    expect(item).toMatchObject({ overdue: true, dueOn: addDays(date, 2) });
    expect((await request(app).post('/api/nait/responsible').set(as(owner)).send({ ids: [item.id], userId: workerId })).status).toBe(200);
    expect((await queue()).counts.overdue).toBeGreaterThanOrEqual(1);

    const { runNaitReminders } = await import('../../server/domain/nait');
    await runNaitReminders(new Date(), [farmId]);
    const alerts = async () => ((await systemDb.execute(sql`SELECT user_id, title, link FROM notifications
      WHERE farm_id = ${farmId} AND type = 'nait_overdue'`)) as any).rows;
    const first = await alerts();
    expect(new Set(first.map((n: any) => n.user_id))).toEqual(new Set([ownerId, workerId]));
    expect(first[0]).toMatchObject({ title: 'NAIT overdue', link: '/app/nait' });
    // Not again for the same action
    await runNaitReminders(new Date(), [farmId]);
    expect((await alerts()).length).toBe(first.length);
  });

  it('NAIT’s file is one column of RFID numbers; an animal without one is listed to enter by hand', async () => {
    const a = await cow(6);
    const b = await cow(7);
    const noTag = await cow(8, { eid: null });
    const date = addDays(today, -1);
    expect((await leave('transfer_out', date, [a, b, noTag], { otherParty: 'TEST Grazier', otherPartyNait: 'TEST-NAIT-4' })).status).toBe(201);
    const ids = await Promise.all([a, b, noTag].map(async id => (await itemFor(id, 'transfer_out')).id));

    expect((await request(app).post('/api/nait/exports').set(as(worker)).send({ ids })).status).toBe(403);
    const res = await request(app).post('/api/nait/exports').set(as(owner)).send({ ids });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.groups).toHaveLength(1);
    const group = res.body.groups[0];
    expect(group.form).toEqual([
      { label: 'Sending or receiving', value: 'Sending' },
      { label: 'Other NAIT number', value: 'TEST-NAIT-4' },
      { label: 'Date the movement took place', value: date },
    ]);
    expect(group.noRfid.map((n: any) => n.animal)).toEqual(['N8']);

    const file = await request(app).get(`/api/nait/exports/${res.body.batchId}?format=csv&group=1`).set(as(owner)).buffer(true);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toMatch(/text\/csv/);
    expect(file.text).toBe('982000000000006\r\n982000000000007\r\n');

    expect((await itemFor(a, 'transfer_out')).status).toBe('exported');
    expect((await itemFor(noTag, 'transfer_out')).status).toBe('pending');
  });

  it('marking done needs NAIT’s reference, records the registration, and can be undone', async () => {
    const calf = await cow(9, { arrival: 'born', dob: addDays(today, -5) });
    const item = await itemFor(calf, 'register');
    expect((await request(app).post('/api/nait/sent').set(as(owner)).send({ ids: [item.id], confirmation: ' ' })).status).toBe(400);
    expect((await request(app).post('/api/nait/sent').set(as(worker)).send({ ids: [item.id], confirmation: 'TEST-REF-1' })).status).toBe(403);
    const res = await request(app).post('/api/nait/sent').set(as(owner)).send({ ids: [item.id], confirmation: 'TEST-REF-1' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await itemFor(calf, 'register')).toMatchObject({ status: 'sent', confirmation: 'TEST-REF-1', sentBy: 'TEST NAIT owner' });
    const unregistered = (await request(app).get('/api/nait/unregistered').set(as(owner))).body;
    expect(unregistered.some((u: any) => u.id === calf)).toBe(false);
    // Sent twice: refused
    expect((await request(app).post('/api/nait/sent').set(as(owner)).send({ ids: [item.id], confirmation: 'TEST-REF-2' })).status).toBe(409);

    expect((await request(app).post(`/api/nait/queue/${item.id}/unsend`).set(as(owner))).status).toBe(200);
    expect(await itemFor(calf, 'register')).toMatchObject({ status: 'pending', confirmation: null });
  });

  it('animals queued by hand stay queued until registered', async () => {
    const bought = await cow(10, { arrival: 'purchased', dob: '2021-08-01', startDate: '2022-01-10' });
    const res = await request(app).post('/api/nait/register').set(as(owner)).send({ animalIds: [bought] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ queued: 1, alreadyQueued: 0 });
    await queue(); // a sync
    expect(await itemFor(bought, 'register')).toMatchObject({ status: 'pending' });
    const again = await request(app).post('/api/nait/register').set(as(owner)).send({ animalIds: [bought] });
    expect(again.body).toMatchObject({ queued: 0, alreadyQueued: 1 });
  });

  it('another farm sees and changes none of it', async () => {
    const mine = (await queue()).items;
    expect(mine.length).toBeGreaterThan(0);
    const theirs = await queue(other);
    expect(theirs.items).toEqual([]);
    const ids = mine.filter((i: any) => i.status === 'pending').map((i: any) => i.id).slice(0, 2);
    expect((await request(app).post('/api/nait/sent').set(as(other)).send({ ids, confirmation: 'TEST-REF-X' })).status).toBe(404);
    expect((await request(app).post('/api/nait/exports').set(as(other)).send({ ids })).status).toBe(404);
    expect((await request(app).post('/api/nait/register').set(as(other)).send({ animalIds: [cows[0].id] })).status).toBe(404);
    const batch = mine.find((i: any) => i.exportBatchId)?.exportBatchId;
    expect((await request(app).get(`/api/nait/exports/${batch}`).set(as(other))).status).toBe(404);
    // Unchanged
    for (const id of ids) {
      expect((await one(sql`SELECT status FROM nait_queue WHERE id = ${id}`)).status).toBe('pending');
    }
  });
});
