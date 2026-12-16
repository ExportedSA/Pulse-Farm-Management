// Land and pasture reports (build guide L1-L6), checked against hand-worked TEST examples.
//
// Builds the real API in-process against the database in .env with two TEST farms:
//   L1 two walks give growth per paddock; a paddock grazed in between is flagged, and uses the
//      stay's pre- and post-grazing covers when they're entered; the wedge sorts paddocks against
//      the farmer's target line.
//   L2 days grazed and animal grazing days per ha from mob stays.
//   L3 a paddock goes from plan to sowing to harvest, with a job, and is out of the wedge while in crop.
//   L4 N, P, K and S per paddock from fertiliser and effluent records, and the CSV.
//   L5 soil tests entered and imported against the right paddocks, with trends.
//   L6 an 8-week feed budget matches a hand calculation.
// Plus who can change what, and that another farm sees none of it. TEST rows are removed at the end.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { addDays } from '../../shared/nait-rules';

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());
const W1 = addDays(today, -20);
const W2 = addDays(today, -10);
const at = (day: string) => `${day}T00:00:00Z`; // 1 pm in New Zealand: the same day there

describe.skipIf(!live)('land and pasture reports', { timeout: 90_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', worker = '', other = '';
  let ownerId = '';
  let farmId = '', otherFarm = '';
  const pdk: Record<string, string> = {};
  let season = '';
  let stayP2 = '', stayP3 = '';
  let cropId = '';

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function member(farm: string, role: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const id = (await one(sql`INSERT INTO users (name, email, password)
      VALUES (${`TEST Land ${role}`}, ${`test-land-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return { id, token: generateToken({ userId: id, farmId: farm, role, name: `TEST Land ${role}` } as any) };
  }
  const reading = (p: string, day: string, cover: number) => systemDb.execute(sql`
    INSERT INTO pasture_cover_measurements (farm_id, pasture_id, measurement_date, cover_kg_dm_ha) VALUES (${farmId}, ${pdk[p]}, ${day}, ${cover})`);
  async function mob(name: string, head: number) {
    return (await one(sql`INSERT INTO animal_groups (farm_id, name, is_mob, head_count) VALUES (${farmId}, ${name}, true, ${head}) RETURNING id`)).id;
  }
  const stay = async (group: string, p: string, head: number, inDay: string, outDay: string) => (await one(sql`
    INSERT INTO pasture_movements (farm_id, group_id, to_pasture_id, moved_at, left_at, moved_by, head_count)
    VALUES (${farmId}, ${group}, ${pdk[p]}, ${at(inDay)}, ${at(outDay)}, ${ownerId}, ${head}) RETURNING id`)).id;

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    const { seasonOfDay } = await import('../../server/domain/land');
    season = seasonOfDay(W2);
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Land Farm') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Land Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    ({ id: ownerId, token: owner } = await member(farmId, 'owner'));
    ({ token: worker } = await member(farmId, 'worker'));
    ({ token: other } = await member(otherFarm, 'owner'));

    for (const [key, area, n] of [['P1', 4, 1], ['P2', 5, 2], ['P3', 3, 3], ['P4', 2, 4]] as const) {
      pdk[key] = (await one(sql`INSERT INTO pastures (farm_id, name, paddock_number, area) VALUES (${farmId}, ${`TEST Pdk ${n}`}, ${n}, ${area}) RETURNING id`)).id;
    }
    // Two walks, ten days apart
    await reading('P1', W1, 2000); await reading('P1', W2, 2500);
    await reading('P2', W1, 2200); await reading('P2', W2, 2000);
    await reading('P3', W1, 2400); await reading('P3', W2, 2300);
    await reading('P4', W1, 2600); await reading('P4', W2, 2700);
    // Grazed between the walks: P2 (covers entered later), P3 (no covers)
    const mobA = await mob('TEST Mob A', 100);
    const mobB = await mob('TEST Mob B', 20);
    const mobC = await mob('TEST Mob C', 50);
    stayP2 = await stay(mobA, 'P2', 100, addDays(W1, 3), addDays(W1, 5));
    stayP3 = await stay(mobC, 'P3', 50, addDays(W1, 4), addDays(W1, 6));
    // After the second walk, two mobs in P1 at once
    await stay(mobB, 'P1', 20, addDays(W2, 1), addDays(W2, 4));
    await stay(mobA, 'P1', 100, addDays(W2, 2), addDays(W2, 3));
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

  it('L1: growth per paddock from two walks; a paddock grazed in between is flagged or uses its covers', async () => {
    let g = (await request(app).get(`/api/land/growth?season=${encodeURIComponent(season)}`).set(as(owner))).body;
    const row = (p: string) => g.rows.find((r: any) => r.pastureId === pdk[p] && r.to === W2);
    // (2500 - 2000) / 10 days
    expect(row('P1')).toMatchObject({ growth: 50, method: 'walks', grazed: false, days: 10 });
    expect(row('P2')).toMatchObject({ growth: null, grazed: true });
    expect(row('P2').note).toMatch(/Enter the pre- and post-grazing covers/);
    expect(row('P3')).toMatchObject({ growth: null, grazed: true });

    // Anyone on the farm can record a stay's covers
    expect((await request(app).patch(`/api/land/stays/${stayP2}/covers`).set(as(worker)).send({ preGrazingCover: 2300, postGrazingCover: 1500 })).status).toBe(200);
    expect((await request(app).patch(`/api/land/stays/${stayP2}/covers`).set(as(worker)).send({ preGrazingCover: 12000 })).status).toBe(400);
    g = (await request(app).get(`/api/land/growth?season=${encodeURIComponent(season)}`).set(as(owner))).body;
    // (2300 - 2200) over 3 days before, (2000 - 1500) over 5 days after: 600 / 8 = 75
    expect(row('P2')).toMatchObject({ growth: 75, method: 'pre and post covers', grazed: true });
    expect(g.flagged).toBe(2);
    // Farm average at the second walk, by area: (50×4 + 75×5 + 10×2) / 11 = 54.1 (P3 left out)
    expect(g.chart.find((c: any) => c.day === W2)).toEqual({ day: W2, growth: 54.1, paddocks: 3, weighting: 'area' });
  });

  it('L1: the wedge sorts paddocks against the farmer’s target line, and needs their targets', async () => {
    let w = (await request(app).get(`/api/land/wedge?asOf=${today}`).set(as(owner))).body;
    expect(w.targets).toBeNull();
    expect(w.bars.every((b: any) => b.target === null)).toBe(true);
    expect((await request(app).put('/api/land/targets').set(as(worker)).send({ preGrazingTarget: 3000, residualTarget: 1500, rotationDays: 30 })).status).toBe(403);
    expect((await request(app).put('/api/land/targets').set(as(owner)).send({ preGrazingTarget: 1500, residualTarget: 1500, rotationDays: 30 })).status).toBe(400);
    expect((await request(app).put('/api/land/targets').set(as(owner)).send({ preGrazingTarget: 3000, residualTarget: 1500, rotationDays: 30 })).status).toBe(200);
    w = (await request(app).get(`/api/land/wedge?asOf=${today}`).set(as(owner))).body;
    // 14 ha by cover: P4 2700 (2 ha), P1 2500 (4), P3 2300 (3), P2 2000 (5). Each at the middle of its share of the area
    expect(w.bars.map((b: any) => [b.paddock, b.cover, b.target, b.grazedInDays])).toEqual([
      ['TEST Pdk 4', 2700, 2893, 2],   // 1/14:   3000 - 1500 × 0.0714
      ['TEST Pdk 1', 2500, 2571, 9],   // 4/14
      ['TEST Pdk 3', 2300, 2196, 16],  // 7.5/14
      ['TEST Pdk 2', 2000, 1768, 25],  // 11.5/14
    ]);
    expect(w.averageCover).toBe(Math.round((2700 * 2 + 2500 * 4 + 2300 * 3 + 2000 * 5) / 14));
    expect(w.targetAverageCover).toBe(2250);
  });

  it('L2: grazing days per paddock and season from mob stays', async () => {
    const r = (await request(app).get(`/api/land/grazing-days?season=${encodeURIComponent(season)}`).set(as(worker))).body;
    const row = (p: string) => r.rows.find((x: any) => x.pastureId === pdk[p]);
    // 100 head × 2 days on 5 ha
    expect(row('P2')).toMatchObject({ daysGrazed: 2, animalGrazingDays: 200, perHa: 40 });
    // 50 × 2 on 3 ha
    expect(row('P3')).toMatchObject({ daysGrazed: 2, animalGrazingDays: 100, perHa: 33.3 });
    // Two mobs together: 3 days grazed, not 4; 20 × 3 + 100 × 1 = 160 on 4 ha
    expect(row('P1')).toMatchObject({ daysGrazed: 3, animalGrazingDays: 160, perHa: 40, stays: 2 });
    expect(row('P4')).toMatchObject({ daysGrazed: 0, animalGrazingDays: 0 });
  });

  it('L3: a paddock goes from plan to sowing to harvest, with its jobs, and is out of the wedge while in crop', async () => {
    expect((await request(app).post('/api/land/crops').set(as(worker)).send({ pastureId: pdk.P4, crop: 'TEST Kale' })).status).toBe(403);
    const made = await request(app).post('/api/land/crops').set(as(owner)).send({
      pastureId: pdk.P4, crop: 'TEST Kale', cultivar: 'TEST Cultivar', plannedSowing: addDays(today, -6), seedRateKgHa: 4, cultivation: 'Direct drilled',
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    cropId = made.body.id;
    const job = await request(app).post(`/api/land/crops/${cropId}/jobs`).set(as(owner)).send({ kind: 'spray', dueDate: addDays(today, -7), note: 'TEST pre-sowing spray' });
    expect(job.status, JSON.stringify(job.body)).toBe(201);
    expect(job.body.title).toBe('Spray: TEST Kale (TEST Cultivar), TEST Pdk 4');

    // Planned only: still in the wedge
    let w = (await request(app).get(`/api/land/wedge?asOf=${today}`).set(as(owner))).body;
    expect(w.bars.some((b: any) => b.pastureId === pdk.P4)).toBe(true);
    expect((await request(app).post(`/api/land/crops/${cropId}/harvests`).set(as(owner)).send({ harvestedOn: today, amount: 1, unit: 'bales' })).status).toBe(409);
    expect((await request(app).post(`/api/land/crops/${cropId}/sow`).set(as(owner)).send({ sownOn: addDays(today, -5) })).status).toBe(200);
    expect((await request(app).post(`/api/land/crops/${cropId}/sow`).set(as(owner)).send({ sownOn: addDays(today, -5) })).status).toBe(409);
    w = (await request(app).get(`/api/land/wedge?asOf=${today}`).set(as(owner))).body;
    expect(w.bars.some((b: any) => b.pastureId === pdk.P4)).toBe(false);
    expect(w.inCrop).toEqual([{ pastureId: pdk.P4, paddock: 'TEST Pdk 4', crop: 'TEST Kale' }]);
    // Before sowing it was in the wedge
    const before = (await request(app).get(`/api/land/wedge?asOf=${addDays(today, -6)}`).set(as(owner))).body;
    expect(before.bars.some((b: any) => b.pastureId === pdk.P4)).toBe(true);

    expect((await request(app).post(`/api/land/crops/${cropId}/harvests`).set(as(owner)).send({ harvestedOn: addDays(today, -6), amount: 20, unit: 'bales' })).status).toBe(400);
    const h = await request(app).post(`/api/land/crops/${cropId}/harvests`).set(as(owner)).send({ harvestedOn: addDays(today, -1), amount: 20, unit: 'bales', kgDmPerBale: 250 });
    expect(h.status, JSON.stringify(h.body)).toBe(201);
    const crops = (await request(app).get('/api/land/crops').set(as(worker))).body;
    const c = crops.find((x: any) => x.id === cropId);
    // 20 bales × 250 kg DM = 5 t DM
    expect(c).toMatchObject({ status: 'harvested', inGround: true, totalTDm: 5, totalBales: 20, seedRateKgHa: 4 });
    expect(c.jobs).toEqual([expect.objectContaining({ title: 'Spray: TEST Kale (TEST Cultivar), TEST Pdk 4', status: 'open', category: 'spray' })]);

    expect((await request(app).post(`/api/land/crops/${cropId}/finish`).set(as(owner)).send({ returnedOn: today })).status).toBe(200);
    w = (await request(app).get(`/api/land/wedge?asOf=${today}`).set(as(owner))).body;
    expect(w.bars.some((b: any) => b.pastureId === pdk.P4)).toBe(true);
  });

  it('L4: nutrients per paddock and season match a hand-worked example, and export as CSV', async () => {
    const rec = (type: string, title: string, paddocks: string[], details: object, areaHa: number | null = null) => systemDb.execute(sql`
      INSERT INTO farm_records (farm_id, type, title, occurred_at, recorded_by, pasture_ids, area_ha, details)
      VALUES (${farmId}, ${type}, ${title}, ${`${addDays(today, -15)} 00:00`}, ${ownerId}, ${JSON.stringify(paddocks)}::jsonb, ${areaHa},
        ${JSON.stringify(details)}::jsonb)`);
    await rec('fertiliser', 'TEST Urea', [pdk.P1, pdk.P2], { product: 'TEST Urea', rate: 100, nPercent: 46 });
    await rec('fertiliser', 'TEST Super', [pdk.P1], { product: 'TEST Super', rate: 200, pPercent: 9, sPercent: 11 });
    await rec('effluent', 'TEST Effluent', [pdk.P3], { depthMm: 5, nKgPerM3: 0.5, pKgPerM3: 0.1, kKgPerM3: 0.6 });
    await rec('fertiliser', 'TEST No rate', [pdk.P2], { product: 'TEST Urea', nPercent: 46 });
    await rec('fertiliser', 'TEST Drawn area', [], { product: 'TEST Urea', rate: 50, nPercent: 46 }, 1.5);

    const r = (await request(app).get(`/api/land/nutrients?season=${encodeURIComponent(season)}`).set(as(worker))).body;
    const row = (p: string) => r.rows.find((x: any) => x.pastureId === pdk[p]);
    // Urea 100 kg/ha × 46% N; super 200 kg/ha × 9% P and 11% S
    expect(row('P1')).toMatchObject({ applications: 2, syntheticN: 46, effluentN: 0, totalN: 46, p: 18, k: 0, s: 22, nitrogenYearSyntheticN: 46, overCap: false });
    expect(row('P2')).toMatchObject({ applications: 1, syntheticN: 46, p: 0 });
    // 5 mm = 50 m³/ha: N 50 × 0.5, P 50 × 0.1, K 50 × 0.6
    expect(row('P3')).toMatchObject({ syntheticN: 0, effluentN: 25, totalN: 25, p: 5, k: 30, notStated: ['S'] });
    expect(r.incomplete.map((x: any) => x.title)).toEqual(['TEST No rate']);
    expect(r.notByPaddock.map((x: any) => x.title)).toEqual(['TEST Drawn area']);
    expect(r.capKgPerHa).toBe(190);
    expect(r.capSource).toMatch(/reg 32/);

    const csv = await request(app).get(`/api/land/nutrients.csv?season=${encodeURIComponent(season)}`).set(as(owner));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain('Synthetic N (kg/ha)');
    expect(csv.text).toContain('TEST Pdk 1,4,2,46,0,46,18,0,22,,46,No,');
  });

  it('L5: soil tests are entered and imported against the right paddocks, with trends', async () => {
    expect((await request(app).post('/api/land/soil-tests').set(as(worker)).send({})).status).toBe(403);
    const first = await request(app).post('/api/land/soil-tests').set(as(owner)).send({
      pastureIds: [pdk.P1], sampledOn: addDays(today, -400), lab: 'TEST Lab', results: [{ test: 'Olsen P', value: 25, unit: 'mg/L' }, { test: 'pH', value: 5.9 }],
    });
    expect(first.status, JSON.stringify(first.body)).toBe(201);

    const file = 'Sample,Paddock,Date,Olsen P,pH,QT K\r\nTEST-A1,TEST Pdk 1,01/11/2026,30,6.0,8\r\nTEST-A2,Pdk 2; 3,01/11/2026,22,5.8,-\r\n';
    const mapping = {
      fileName: 'TEST soil.csv', text: file, paddockColumn: 1, dateColumn: 2, labRefColumn: 0, lab: 'TEST Lab',
      tests: [{ column: 3, test: 'Olsen P', unit: 'mg/L' }, { column: 4, test: 'pH' }, { column: 5, test: 'Potassium (QT K)', unit: 'MAF units' }],
    };
    const preview = await request(app).post('/api/land/soil-tests/import').set(as(owner)).send(mapping);
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ rows: 2, ready: 2, saved: 0, problems: [] });
    expect(preview.body.preview[1].paddocks).toEqual(['TEST Pdk 2', 'TEST Pdk 3']);
    // A paddock that isn't on the farm: nothing is saved
    const bad = await request(app).post('/api/land/soil-tests/import?commit=1').set(as(owner))
      .send({ ...mapping, text: file + 'TEST-A3,TEST Nowhere,01/11/2026,20,6.1,7\r\n' });
    expect(bad.status).toBe(422);
    expect(bad.body.problems).toEqual([{ row: 4, problem: 'No paddock called “TEST Nowhere” on this farm' }]);
    const saved = await request(app).post('/api/land/soil-tests/import?commit=1').set(as(owner)).send(mapping);
    expect(saved.status).toBe(201);
    expect(saved.body.saved).toBe(2);

    const { tests, trends } = (await request(app).get('/api/land/soil-tests').set(as(worker))).body;
    expect(tests).toHaveLength(3);
    const p1 = trends.find((t: any) => t.pastureId === pdk.P1);
    const olsen = p1.series.find((s: any) => s.test === 'Olsen P');
    expect(olsen.points.map((x: any) => x.value)).toEqual([25, 30]);
    expect(olsen.change).toBe(5);
    const p3 = trends.find((t: any) => t.pastureId === pdk.P3);
    expect(p3.series.map((s: any) => s.test).sort()).toEqual(['Olsen P', 'pH']); // QT K was "-": not tested
  });

  it('L6: an 8-week feed budget matches a hand calculation', async () => {
    // Register: 10 mixed-age cows and 5 rising one-year heifers
    for (let i = 0; i < 10; i++) await systemDb.execute(sql`INSERT INTO animals (farm_id, visual_id, sex, date_of_birth, status) VALUES (${farmId}, ${`TEST C${i}`}, 'female', '2019-08-01', 'active')`);
    const calfBorn = addDays(today, -100);
    for (let i = 0; i < 5; i++) await systemDb.execute(sql`INSERT INTO animals (farm_id, visual_id, sex, date_of_birth, status) VALUES (${farmId}, ${`TEST H${i}`}, 'female', ${calfBorn}, 'active')`);
    await systemDb.execute(sql`INSERT INTO farm_records (farm_id, type, title, occurred_at, recorded_by, details)
      VALUES (${farmId}, 'feed_in', 'TEST Barley', ${`${addDays(today, -3)} 00:00`}, ${ownerId}, ${JSON.stringify({ supplier: 'TEST', product: 'TEST Barley', quantity: 2, unit: 't' })}::jsonb)`);

    // No intakes yet: the budget says what's missing rather than assume
    let b = (await request(app).post('/api/land/feed-budget').set(as(worker)).send({ start: today })).body;
    expect(b.missing).toEqual(expect.arrayContaining(['intake for Mixed-age cows', 'intake for Rising one-year heifers']));
    expect(b.weeks[0].demand).toBeNull();

    expect((await request(app).put('/api/land/feed-budget/settings').set(as(worker)).send({ intakes: {} })).status).toBe(403);
    const set = await request(app).put('/api/land/feed-budget/settings').set(as(owner))
      .send({ intakes: { 'Mixed-age cows': 18, 'Rising one-year heifers': 5 }, supplementDm: { 'TEST Barley|t': 860 } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);

    b = (await request(app).post('/api/land/feed-budget').set(as(worker)).send({ start: today, weeks: 8, growth: [null, 10], supplementFed: [700] })).body;
    expect(b.missing).toEqual([]);
    // Demand: 10 × 18 + 5 × 5 = 205 kg DM/day, 1,435 a week
    expect(b.demandPerDay).toBe(205);
    expect(b.classes).toEqual(expect.arrayContaining([
      { stockClass: 'Mixed-age cows', head: 10, intake: 18, kgDmPerDay: 180 },
      { stockClass: 'Rising one-year heifers', head: 5, intake: 5, kgDmPerDay: 25 },
    ]));
    // Above the 1,500 residual: P1 1000 × 4 + P2 500 × 5 + P3 800 × 3 + P4 1200 × 2 = 11,300 kg DM on 14 ha
    expect(b.grazingAreaHa).toBe(14);
    expect(b.pastureAvailableKgDm).toBe(11300);
    // 2 t of barley × 860 kg DM/t
    expect(b.supplementKgDm).toBe(1720);
    expect(b.measuredGrowth).toMatchObject({ day: W2, growth: 54.1 });
    expect(b.weeks).toHaveLength(8);
    // Week 1: growth 54.1 × 14 × 7 = 5,302, plus 700 fed, less 1,435 = 4,567 surplus
    expect(b.weeks[0]).toMatchObject({ growth: 5302, supplementFed: 700, demand: 1435, balance: 4567, state: 'surplus', pastureAvailableAtEnd: 15867, supplementLeft: 1020 });
    // Week 2: entered growth 10 × 14 × 7 = 980, less 1,435 = -455 deficit
    expect(b.weeks[1]).toMatchObject({ growthRate: 10, growthSource: 'entered', growth: 980, balance: -455, state: 'deficit', pastureAvailableAtEnd: 15412 });
    // Weeks 3-8 use the measured growth again
    expect(b.weeks[7]).toMatchObject({ growth: 5302, balance: 3867, pastureAvailableAtEnd: 15412 + 6 * 3867 });
  });

  it('another farm sees and changes none of it', async () => {
    expect((await request(app).get('/api/land/crops').set(as(other))).body).toEqual([]);
    expect((await request(app).get('/api/land/soil-tests').set(as(other))).body.tests).toEqual([]);
    expect((await request(app).patch(`/api/land/stays/${stayP3}/covers`).set(as(other)).send({ postGrazingCover: 1500 })).status).toBe(404);
    expect((await request(app).post(`/api/land/crops/${cropId}/finish`).set(as(other)).send({ returnedOn: today })).status).toBe(404);
    expect((await request(app).post('/api/land/crops').set(as(other)).send({ pastureId: pdk.P1, crop: 'TEST' })).status).toBe(404);
    expect((await request(app).post('/api/land/soil-tests').set(as(other)).send({ pastureIds: [pdk.P1], sampledOn: today, results: [{ test: 'pH', value: 6 }] })).status).toBe(404);
    const w = (await request(app).get('/api/land/wedge').set(as(other))).body;
    expect(w.bars).toEqual([]);
  });
});
