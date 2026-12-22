// The shed loop (build guide X1), in simulation, against TEST farms.
//
// Runs the real API and the /ws/shed link on a local port against the database in .env. A TEST herd of
// six tagged cows gets its draft list from its records: one on milk withholding, one mated, one treated
// for lameness, one on a vet visit, one drying off, and one with nothing. A simulated Stride
// (server/sim/strideSimulator.ts) connects with the farm's link token and runs a milking: the withheld
// cow raises the alert at her bail, both from the snapshot (as Stride shows it offline) and from Pulse
// (which checks the read against the treatment records), and is drafted to the withholding lane. The
// milking is recorded, the alert is kept once per read, staff mark it seen, and another farm sees none.
// TEST rows are removed at the end. Needs DATABASE_URL and JWT_SECRET; skipped without them.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
const EID = (n: number) => `TESTLOOP00${n}`;

describe.skipIf(!live)('shed loop (X1)', { timeout: 120_000 }, () => {
  let app: express.Express;
  let server: Server;
  let url = '';
  let systemDb: any;
  let shedLink: any;
  let linkToken = '';
  let gatewayId = '';
  const farms: string[] = [];
  const people: string[] = [];
  const cow: Record<number, string> = {};
  let owner = '', worker = '', other = '', ownerId = '';
  let farmId = '', otherFarm = '';
  const stamp = Date.now();
  let setupDay = ''; // the farm day the TEST records were made on (stays put if midnight passes mid-test)

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());

  async function member(farm: string, role: string, name: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const email = `test-x1-${role}-${stamp}-${people.length}@example.test`;
    const id = (await one(sql`INSERT INTO users (name, email, password) VALUES (${name}, ${email}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return { id, token: generateToken({ userId: id, farmId: farm, role, name } as any) };
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    const { newLinkToken } = await import('../../server/domain/shed');
    ({ shedLink } = await import('../../server/shed-link'));
    app = express();
    app.use(express.json());
    server = await registerRoutes(app);
    shedLink.initialize(server);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;

    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Shed Loop Farm') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Shed Loop Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    ({ token: owner, id: ownerId } = await member(farmId, 'owner', 'TEST Loop Owner'));
    ({ token: worker } = await member(farmId, 'worker', 'TEST Loop Worker'));
    ({ token: other } = await member(otherFarm, 'owner', 'TEST Loop Other'));
    const t = newLinkToken();
    linkToken = t.token;
    gatewayId = (await one(sql`INSERT INTO hardware_gateways (farm_id, name, kind, link_token_hash)
      VALUES (${farmId}, 'TEST shed', 'stride', ${t.hash}) RETURNING id`)).id;

    for (const n of [1, 2, 3, 4, 5, 6]) {
      cow[n] = (await one(sql`INSERT INTO animals (farm_id, eid, visual_id, sex, status)
        VALUES (${farmId}, ${EID(n)}, ${`60${n}`}, 'female', 'active') RETURNING id`)).id;
    }
    const day = today();
    setupDay = day;
    const plus = (d: number) => new Date(Date.parse(`${day}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
    // 601: on milk withholding until tomorrow
    await systemDb.execute(sql`INSERT INTO animal_treatments (farm_id, animal_id, cow_id, staff_member_id, staff_member, date_time,
      status, milk_withholding_hours, milk_clear_at)
      VALUES (${farmId}, ${cow[1]}, '601', ${ownerId}, 'TEST', ${`${day}T06:00`}, 'active', 72, ${new Date(Date.now() + 24 * 3600_000).toISOString()})`);
    // 602: mated (AI) today
    await systemDb.execute(sql`INSERT INTO breeding_records (farm_id, animal_id, breeding_date, breeding_method, recorded_by)
      VALUES (${farmId}, ${cow[2]}, ${day}, 'ai', ${ownerId})`);
    // 603: treated for digital dermatitis (MINDA Lameness category) today, no milk withholding
    const dd = (await one(sql`SELECT id FROM conditions WHERE farm_id IS NULL AND code = 'DD'`)).id;
    await systemDb.execute(sql`INSERT INTO animal_treatments (farm_id, animal_id, cow_id, staff_member_id, staff_member, date_time, condition_id, status)
      VALUES (${farmId}, ${cow[3]}, '603', ${ownerId}, 'TEST', ${`${day}T06:30`}, ${dd}, 'completed')`);
    // 604: on a vet visit tomorrow
    await systemDb.execute(sql`INSERT INTO vet_visits (farm_id, scheduled_date, visit_type, status, animal_ids)
      VALUES (${farmId}, ${plus(1)}, 'routine', 'scheduled', ${JSON.stringify([cow[4]])}::jsonb)`);
    // 605: drying off tomorrow
    await systemDb.execute(sql`INSERT INTO lactation_records (farm_id, animal_id, lactation_number, calving_date, status, dry_off_date, recorded_by)
      VALUES (${farmId}, ${cow[5]}, 3, ${plus(-250)}, 'milking', ${plus(1)}, ${ownerId})`);
    // 606: nothing
  }, 120_000);

  afterAll(async () => {
    shedLink?.close();
    await new Promise(resolve => server?.close(resolve));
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

  it('drafts from the records, raises the withholding alert at her bail, and records the milking', async () => {
    const rules = [
      { name: 'TEST Withheld', lane: 'LEFT', priority: 10, conditionType: 'milk_withholding' },
      { name: 'TEST Lame', lane: 'RIGHT', priority: 8, conditionType: 'lameness', withinHours: 48 },
      { name: 'TEST Mated', lane: 'RIGHT', priority: 6, conditionType: 'mating', withinHours: 24 },
      { name: 'TEST Vet', lane: 'LEFT', priority: 4, conditionType: 'vet_check', withinHours: 48 },
      { name: 'TEST Dry off', lane: 'RIGHT', priority: 2, conditionType: 'dry_off', withinHours: 48 },
    ];
    for (const r of rules) expect((await request(app).post('/api/hardware/draft-rules').set(as(owner)).send(r)).status).toBe(201);
    // The new conditions need their hours
    expect((await request(app).post('/api/hardware/draft-rules').set(as(owner)).send({ name: 'x', lane: 'LEFT', conditionType: 'mating' })).status).toBe(400);

    const { runSimulatedStride } = await import('../../server/sim/strideSimulator');
    const run = await runSimulatedStride(url, linkToken, { bails: 2 });
    const snap = run.snapshot;
    expect(snap.herd).toHaveLength(6);
    expect(snap.bailAlerts.map((a: any) => a.eid)).toEqual([EID(1)]);

    // Each cow drafted from her records; the one with none goes Stride's default way
    const lane = (n: number) => run.plan.drafts.find(d => d.eid === EID(n))!;
    expect(lane(1)).toMatchObject({ lane: 'LEFT', source: 'pulse' });
    expect(lane(1).reason).toMatch(/^TEST Withheld: Milk withholding until /);
    expect(lane(2)).toMatchObject({ lane: 'RIGHT', source: 'pulse', reason: `TEST Mated: Mated ${setupDay}` });
    expect(lane(3)).toMatchObject({ lane: 'RIGHT', source: 'pulse', reason: `TEST Lame: Lameness treatment ${setupDay}` });
    expect(lane(4)).toMatchObject({ lane: 'LEFT', source: 'pulse' });
    expect(lane(4).reason).toMatch(/^TEST Vet: Vet visit /);
    expect(lane(5)).toMatchObject({ lane: 'RIGHT', source: 'pulse' });
    expect(lane(5).reason).toMatch(/^TEST Dry off: Drying off /);
    expect(lane(6)).toMatchObject({ lane: 'STRAIGHT', source: 'default' });

    // The alert at her bail: from the snapshot (Stride, offline-safe) and from Pulse's own check
    expect(run.plan.alerts).toHaveLength(1);
    expect(run.plan.alerts[0]).toMatchObject({ eid: EID(1), cowNumber: '601', bail: 1 });
    expect(run.pulseAlerts).toHaveLength(1);
    expect(run.pulseAlerts[0]).toMatchObject({ eid: EID(1), cowNumber: '601', bail: 1 });
    expect(run.pulseAlerts[0].message).toMatch(/^Cow 601 at bail 1 is on milk withholding \(until .+\)\. Keep her milk out of the vat\.$/);

    // Kept once per read: Stride resending the batch raises nothing new
    const { storeEvents } = await import('../../server/domain/shed');
    const again = await storeEvents(farmId, gatewayId, run.plan.events);
    expect(again.alerts).toEqual([]);
    expect((await one(sql`SELECT count(*)::int AS n FROM shed_alerts WHERE farm_id = ${farmId}`)).n).toBe(1);

    // The milking is recorded: every tagged cow read at a bail, the withheld one marked
    const milked = await request(app).get('/api/hardware/milkings').set(as(worker));
    expect(milked.status).toBe(200);
    const cows = milked.body.milkings.flatMap((m: any) => m.cows);
    expect(cows.map((c: any) => c.cowNumber).sort()).toEqual(['601', '602', '603', '604', '605', '606']);
    expect(cows.filter((c: any) => c.alert).map((c: any) => c.cowNumber)).toEqual(['601']);
    expect(milked.body.taggedHerd).toBe(6);

    // Staff see the alert and mark it seen; another farm sees none
    const alerts = await request(app).get('/api/hardware/alerts').set(as(worker));
    expect(alerts.body).toHaveLength(1);
    expect(alerts.body[0].seenAt).toBeNull();
    expect((await request(app).get('/api/hardware/alerts').set(as(other))).body).toEqual([]);
    expect((await request(app).post(`/api/hardware/alerts/${alerts.body[0].id}/seen`).set(as(other))).status).toBe(404);
    expect((await request(app).post(`/api/hardware/alerts/${alerts.body[0].id}/seen`).set(as(worker))).status).toBe(200);
    const seen = (await request(app).get('/api/hardware/alerts').set(as(owner))).body[0];
    expect(seen.seenBy).toBe('TEST Loop Worker');
    expect((await request(app).get('/api/hardware/milkings').set(as(other))).body.milkings).toEqual([]);

    // The draft preview agrees with the gate
    const preview = await request(app).get(`/api/hardware/draft/rules/preview?eid=${EID(1)}`).set(as(owner));
    expect(preview.body).toMatchObject({ direction: 'left', cowNumber: '601' });
    expect(preview.body.bailAlert).toMatch(/^Cow 601: Milk withholding until /);

    // A real (not simulated) gateway won't run a simulated milking outside training mode; a worker can't either
    const { isDemoMode, setDemoMode } = await import('../../server/config/demoMode');
    const training = isDemoMode();
    setDemoMode(false);
    try {
      expect((await request(app).post('/api/hardware/simulate-milking').set(as(worker))).status).toBe(403);
      expect((await request(app).post('/api/hardware/simulate-milking').set(as(owner))).status).toBe(409);
    } finally {
      setDemoMode(training);
    }
  });

  it('runs a simulated milking on a simulated gateway from the Shed page', async () => {
    await systemDb.execute(sql`UPDATE hardware_gateways SET simulated = true WHERE id = ${gatewayId}`);
    const res = await request(app).post('/api/hardware/simulate-milking').set(as(owner)).send({ bails: 4 });
    expect(res.status).toBe(200);
    expect(res.body.milked).toBe(6);
    expect(res.body.alerts.map((a: any) => a.eid)).toEqual([EID(1)]);
    expect(res.body.drafted.find((d: any) => d.eid === EID(1)).lane).toBe('LEFT');
    expect((await one(sql`SELECT count(*)::int AS n FROM shed_alerts WHERE farm_id = ${farmId}`)).n).toBe(2);
  });
});
