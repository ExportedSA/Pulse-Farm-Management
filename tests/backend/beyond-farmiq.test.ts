// Beyond FarmIQ (build guide X1-X5), against TEST farms.
//
// Builds the real API in-process against the database in .env:
//   X4 a TEST herd of four cows is ranked from their records only; each cow's place is explained
//      from her records, the order changes when the weightings change, and the season's keep and
//      cull list is saved (with a cow moved by hand). Workers can't change it; another farm sees none.
//   X5 a TEST farm's report for last week matches its records (milk, stock, treatments still on
//      withholding at the week's end, incidents, jobs done and overdue, a contractor whose insurance
//      has expired), is emailed to the owner, and is sent on with the owner's note.
//   X2 a TEST farm's four paddocks get NDVI from TEST images (a stand-in for the imagery catalogue, so
//      nothing is fetched): off until the owner turns it on; image dates and cloud cover shown; the
//      estimate is calibrated against TEST walks and its error against them reported; a newer image
//      fills the gap after the last walk; walks are never written; another farm sees none.
// Emails are caught here, never sent. TEST rows are removed at the end.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { DEFAULT_WEIGHTS, RANK_FACTORS, rankCows, type RankingView, type RankWeights } from '../../shared/cow-ranking';
import { addDays } from '../../shared/nait-rules';
import type { WeeklyReportRow } from '../../shared/weekly-report';
import type { SatelliteView } from '../../shared/satellite';

const emails = vi.hoisted(() => [] as { to: string; subject: string; text?: string }[]);
vi.mock('../../server/services/email-service', async importOriginal => {
  const original = await importOriginal<any>();
  original.emailService.sendEmail = async (o: any) => { emails.push({ to: o.to, subject: o.subject, text: o.text }); return { success: true }; };
  return original;
});

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;

describe.skipIf(!live)('beyond FarmIQ', { timeout: 120_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', worker = '', other = '', ownerId = '', ownerEmail = '';
  let farmId = '', otherFarm = '';
  const stamp = Date.now();

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function member(farm: string, role: string, name: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const email = `test-x-${role}-${stamp}-${people.length}@example.test`;
    const id = (await one(sql`INSERT INTO users (name, email, password) VALUES (${name}, ${email}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return { id, token: generateToken({ userId: id, farmId: farm, role, name } as any) };
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Beyond Farm') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Beyond Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    ({ token: owner, id: ownerId } = await member(farmId, 'owner', 'TEST Beyond Owner'));
    ownerEmail = (await one(sql`SELECT email FROM users WHERE id = ${ownerId}`)).email;
    ({ token: worker } = await member(farmId, 'worker', 'TEST Beyond Worker'));
    ({ token: other } = await member(otherFarm, 'owner', 'TEST Other Owner'));
  }, 120_000);

  afterAll(async () => {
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

  it('X4: ranks a TEST herd from its records, explains each place, and follows the weightings', async () => {
    const first = await request(app).get('/api/cow-ranking').set(as(owner));
    expect(first.status).toBe(200);
    const { startsOn, endsOn } = (first.body as RankingView).season;
    const day = (offset: number) => new Date(Date.parse(`${startsOn}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
    const endYear = Number(endsOn.slice(0, 4));
    const mc = (await one(sql`SELECT id FROM conditions WHERE farm_id IS NULL AND code = 'MC'`)).id;
    const dd = (await one(sql`SELECT id FROM conditions WHERE farm_id IS NULL AND code = 'DD'`)).id;

    // Four TEST cows: 101 good all round; 102 high SCC and two mastitis cases, old; 103 lame and
    // empty; 104 the youngest, low milk, no Breeding Worth imported
    const herd: Record<string, { ms: number; scc: number; age: number; bw: number | null; held: number | null; empty?: boolean }> = {
      'TEST 101': { ms: 2.0, scc: 80, age: 4, bw: 150, held: 60 },
      'TEST 102': { ms: 1.5, scc: 400, age: 8, bw: 90, held: 90 },
      'TEST 103': { ms: 1.8, scc: 120, age: 5, bw: 120, held: null, empty: true },
      'TEST 104': { ms: 1.2, scc: 150, age: 3, bw: null, held: 70 },
    };
    const ids: Record<string, string> = {};
    for (const [tag, c] of Object.entries(herd)) {
      const bv = c.bw == null ? null : JSON.stringify({ bw: c.bw });
      const id = (await one(sql`
        INSERT INTO animals (farm_id, visual_id, sex, status, date_of_birth, breeding_values)
        VALUES (${farmId}, ${tag}, 'female', 'active', ${`${endYear - c.age}-01-15`}, ${bv}::jsonb) RETURNING id`)).id;
      ids[tag] = id;
      await systemDb.execute(sql`INSERT INTO calving_records (farm_id, dam_id, calving_date, recorded_by) VALUES (${farmId}, ${id}, ${day(60)}, ${ownerId})`);
      await systemDb.execute(sql`INSERT INTO herd_test_results (farm_id, animal_id, test_date, milk_solids_kg, scc) VALUES (${farmId}, ${id}, ${day(130)}, ${c.ms}, ${c.scc})`);
      if (c.held != null) {
        await systemDb.execute(sql`INSERT INTO breeding_records (farm_id, animal_id, breeding_date, breeding_method, recorded_by, pregnancy_result, pregnancy_check_date)
          VALUES (${farmId}, ${id}, ${day(60 + c.held)}, 'ai', ${ownerId}, 'pregnant', ${day(200)})`);
      } else {
        await systemDb.execute(sql`INSERT INTO breeding_records (farm_id, animal_id, breeding_date, breeding_method, recorded_by, pregnancy_result, pregnancy_check_date)
          VALUES (${farmId}, ${id}, ${day(130)}, 'ai', ${ownerId}, 'not_pregnant', ${day(200)})`);
      }
    }
    const treat = async (tag: string, conditionId: string, retreatmentOf: string | null = null) => (await one(sql`
      INSERT INTO animal_treatments (farm_id, animal_id, staff_member_id, staff_member, date_time, condition_id, retreatment_of)
      VALUES (${farmId}, ${ids[tag]}, ${ownerId}, 'TEST Beyond Owner', ${`${day(100)}T07:00`}, ${conditionId}, ${retreatmentOf}) RETURNING id`)).id;
    const firstCase = await treat('TEST 102', mc);
    await treat('TEST 102', mc);
    await treat('TEST 102', mc, firstCase); // a retreatment: the same case
    await treat('TEST 103', dd);

    const res = await request(app).get('/api/cow-ranking').set(as(owner));
    expect(res.status).toBe(200);
    const view = res.body as RankingView;
    expect(view.cows).toHaveLength(4);
    const cow = (tag: string) => view.cows.find(c => c.tag === tag)!;
    expect(cow('TEST 102')).toMatchObject({ mastitis: 2, lameness: 0, scc: 400, milkSolids: 1.5, daysToConception: 90, age: 8, breedingWorth: 90 });
    expect(cow('TEST 103')).toMatchObject({ lameness: 1, empty: true, daysToConception: null });
    expect(cow('TEST 104')).toMatchObject({ breedingWorth: null, age: 3, daysToConception: 70 });

    // Every factor counted the same: 101 first, 102 last and on the cull list (bottom 25%)
    const order = (w: RankWeights) => rankCows(view.cows, w, 25).map(r => r.tag);
    const ranked = rankCows(view.cows, DEFAULT_WEIGHTS, 25);
    expect(ranked.map(r => r.tag)).toEqual(['TEST 101', 'TEST 104', 'TEST 103', 'TEST 102']);
    expect(ranked.map(r => r.list)).toEqual(['keep', 'keep', 'keep', 'cull']);
    // Her place is explained from her records
    const last = ranked[3];
    expect(last.why).toMatch(/^4 of 4: /);
    expect(last.why).toContain('mastitis: 2 cases (herd 0.5 cases)');
    expect(last.why).toContain('SCC: 400 (herd 188)');
    expect(last.why).toContain('age: 8 years (herd 5 years)');
    expect(last.factors.find(f => f.factor === 'mastitis')).toMatchObject({ value: '2 cases', points: 0 });
    expect(ranked.find(r => r.tag === 'TEST 104')!.factors.find(f => f.factor === 'breedingWorth')).toMatchObject({ value: 'Not imported', points: null });
    expect(ranked.find(r => r.tag === 'TEST 104')!.counted).toBe(RANK_FACTORS.length - 1);

    // The order follows the weightings
    const none = Object.fromEntries(RANK_FACTORS.map(f => [f.key, 0])) as RankWeights;
    expect(order({ ...none, age: 10 })).toEqual(['TEST 104', 'TEST 101', 'TEST 103', 'TEST 102']);
    expect(order({ ...none, lameness: 10, reproduction: 10 }).at(-1)).toBe('TEST 103');
    expect(order({ ...none, milkSolids: 10 })).toEqual(['TEST 101', 'TEST 103', 'TEST 102', 'TEST 104']);

    // Saving the season's list: worked out again on the server; 103 moved to the cull list by hand
    expect((await request(app).post('/api/cow-ranking/list').set(as(worker)).send({ weights: DEFAULT_WEIGHTS, cullPercent: 25 })).status).toBe(403);
    expect((await request(app).post('/api/cow-ranking/list').set(as(owner)).send({ weights: { ...DEFAULT_WEIGHTS, age: 11 }, cullPercent: 25 })).status).toBe(400);
    const saved = await request(app).post('/api/cow-ranking/list').set(as(owner))
      .send({ day: startsOn, weights: DEFAULT_WEIGHTS, cullPercent: 25, moved: { [ids['TEST 103']]: 'cull' } });
    expect(saved.status).toBe(200);
    const after = (await request(app).get('/api/cow-ranking').set(as(owner))).body as RankingView;
    expect(after.cullPercent).toBe(25);
    expect(after.saved!.entries.map(e => [e.tag, e.list, e.changedByHand])).toEqual([
      ['TEST 101', 'keep', false], ['TEST 104', 'keep', false], ['TEST 103', 'cull', true], ['TEST 102', 'cull', false],
    ]);

    // Another farm sees none of it
    const theirs = (await request(app).get('/api/cow-ranking').set(as(other))).body as RankingView;
    expect(theirs.cows).toHaveLength(0);
    expect(theirs.saved).toBeNull();
  });
  it('X5: last week\'s report matches the records, is emailed to the owner and sent on with a note', async () => {
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());
    const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
    const week = addDays(addDays(today, -((weekday + 6) % 7)), -7);   // last week's Monday
    const next = addDays(week, 7);
    const d = (n: number) => addDays(week, n);

    // Milk on two days of the week, and one the week before (not counted)
    await systemDb.execute(sql`INSERT INTO milk_records (farm_id, date, total_volume, average_fat, average_protein) VALUES
      (${farmId}, ${d(0)}, 1000, 5.0, 4.0), (${farmId}, ${d(1)}, 1200, 5.2, 4.0), (${farmId}, ${d(-1)}, 999, 4.0, 3.0)`);
    // A TEST cow treated in the week, still on milk withholding at its end; another clear during it
    const cow = (await one(sql`INSERT INTO animals (farm_id, visual_id, sex, status) VALUES (${farmId}, 'TEST 501', 'female', 'active') RETURNING id`)).id;
    const cow2 = (await one(sql`INSERT INTO animals (farm_id, visual_id, sex, status) VALUES (${farmId}, 'TEST 502', 'female', 'active') RETURNING id`)).id;
    const mc = (await one(sql`SELECT id FROM conditions WHERE farm_id IS NULL AND code = 'MC'`)).id;
    const treat = (animal: string, day: string, clearAt: string) => systemDb.execute(sql`
      INSERT INTO animal_treatments (farm_id, animal_id, staff_member_id, staff_member, date_time, condition_id, milk_clear_at)
      VALUES (${farmId}, ${animal}, ${ownerId}, 'TEST Beyond Owner', ${`${day}T08:00`}, ${mc}, ${clearAt}::timestamptz)`);
    await treat(cow, d(4), `${addDays(next, 2)}T08:00:00+13:00`);
    await treat(cow2, d(1), `${d(3)}T08:00:00+13:00`);
    // An incident in the week; jobs done in it, overdue at its end, and due later
    await systemDb.execute(sql`INSERT INTO safety_incidents (farm_id, type, description, severity, occurred_at, reported_by)
      VALUES (${farmId}, 'near_miss', 'TEST quad bike nearly rolled on the race', 'moderate', ${`${d(2)}T01:00:00`}, ${ownerId})`);
    await systemDb.execute(sql`INSERT INTO jobs (farm_id, title, status, created_by_id, due_date, completed_at) VALUES
      (${farmId}, 'TEST Fix the trough', 'completed', ${ownerId}, ${`${d(2)}T00:00:00`}, ${`${d(3)}T01:00:00`}),
      (${farmId}, 'TEST Spray thistles', 'open', ${ownerId}, ${`${d(1)}T00:00:00`}, NULL),
      (${farmId}, 'TEST Order silage', 'open', ${ownerId}, ${`${addDays(next, 5)}T00:00:00`}, NULL),
      (${farmId}, 'TEST Old job', 'completed', ${ownerId}, NULL, ${`${d(-3)}T01:00:00`})`);
    // An approved contractor whose insurance ran out in the week
    await systemDb.execute(sql`INSERT INTO contractors (farm_id, company_name, is_active, pre_qualification_status, pre_qualification_expiry_date, insurance_expiry_date)
      VALUES (${farmId}, 'TEST Fencing Ltd', true, 'approved', ${addDays(today, 200)}, ${d(2)})`);

    expect((await request(app).post('/api/weekly-reports').set(as(worker)).send({ week })).status).toBe(403);
    expect((await request(app).post('/api/weekly-reports').set(as(owner)).send({ week: d(1) })).status).toBe(400);
    emails.length = 0;
    const built = await request(app).post('/api/weekly-reports').set(as(owner)).send({ week, email: true });
    expect(built.status).toBe(201);
    const r = (built.body as WeeklyReportRow).report;
    expect(r.week).toEqual({ from: week, to: d(6) });
    expect(r.milk).toMatchObject({ days: 2, litres: 2200, fat: 5.1, protein: 4 });
    expect(r.treatments.started).toBe(2);
    expect(r.treatments.byCondition).toEqual([{ condition: 'Mastitis - Clinical', count: 2 }]);
    expect(r.treatments.milkWithholding.map(w => w.animal)).toEqual(['TEST 501']);
    expect(r.incidents).toHaveLength(1);
    expect(r.incidents[0]).toMatchObject({ type: 'near_miss', severity: 'moderate', description: 'TEST quad bike nearly rolled on the race' });
    expect(r.jobs.done.map(j => j.title)).toEqual(['TEST Fix the trough']);
    expect(r.jobs.overdue.map(j => j.title)).toEqual(['TEST Spray thistles']);
    expect(r.compliance.contractors).toHaveLength(1);
    expect(r.compliance.contractors[0].name).toBe('TEST Fencing Ltd');
    expect(r.compliance.contractors[0].reasons.join(' ')).toMatch(/expired/i);
    expect(r.stock.head).toBeGreaterThanOrEqual(0);
    expect(r.problems).toEqual([]);

    // Emailed to the owner, with the week's records in it
    expect(emails.map(e => e.to)).toEqual([ownerEmail]);
    expect(emails[0].subject).toBe(`TEST Beyond Farm: week of ${new Date(`${week}T00:00:00`).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' })} to ${new Date(`${d(6)}T00:00:00`).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' })}`);
    expect(emails[0].text).toContain('2,200 litres over 2 days recorded.');
    expect(emails[0].text).toContain('TEST 501 (clear');
    expect(emails[0].text).toContain('1 overdue: TEST Spray thistles');
    expect(emails[0].text).toContain("TEST Fencing Ltd can't be given jobs");
    expect(emails[0].text).toContain('/app/weekly-report?week=' + week);

    // The owner's note, then sent on; a worker can't, and a bad address is refused
    const id = (built.body as WeeklyReportRow).id;
    expect((await request(app).put(`/api/weekly-reports/${id}/note`).set(as(owner)).send({ note: 'TEST Dry week; silage from Thursday.' })).status).toBe(200);
    expect((await request(app).post(`/api/weekly-reports/${id}/send`).set(as(worker)).send({ to: 'test-x5-bank@example.test' })).status).toBe(403);
    expect((await request(app).post(`/api/weekly-reports/${id}/send`).set(as(owner)).send({ to: 'not an email' })).status).toBe(400);
    emails.length = 0;
    expect((await request(app).post(`/api/weekly-reports/${id}/send`).set(as(owner)).send({ to: 'test-x5-bank@example.test' })).status).toBe(200);
    expect(emails).toHaveLength(1);
    expect(emails[0].to).toBe('test-x5-bank@example.test');
    expect(emails[0].text).toContain('TEST Beyond Owner sent you TEST Beyond Farm');
    expect(emails[0].text).toContain('TEST Dry week; silage from Thursday.');
    expect(emails[0].text).not.toContain('/app/weekly-report');

    const list = await request(app).get('/api/weekly-reports').set(as(owner));
    const saved = (list.body.reports as WeeklyReportRow[]).find(x => x.id === id)!;
    expect(saved.note).toBe('TEST Dry week; silage from Thursday.');
    expect(saved.emailedAt).not.toBeNull();
    expect(saved.sends.map(s => s.to)).toEqual(['test-x5-bank@example.test']);
    expect((await request(app).get('/api/weekly-reports').set(as(other))).body.reports).toHaveLength(0);
    expect((await request(app).put(`/api/weekly-reports/${id}/note`).set(as(other)).send({ note: 'x' })).status).toBe(404);
  });
  it('X2: shows the satellite layer with image dates, calibrated against walks, with its error reported', async () => {
    const { useImagerySource } = await import('../../server/domain/satellite');
    // Four TEST paddocks side by side (a made-up spot in the Waikato), each 0.002° by 0.0015°
    const paddocks: { id: string; name: string; minX: number }[] = [];
    for (let i = 0; i < 4; i++) {
      const x0 = 175.31 + i * 0.0025, y0 = -37.79;
      const wkt = `MULTIPOLYGON(((${x0} ${y0},${x0 + 0.002} ${y0},${x0 + 0.002} ${y0 - 0.0015},${x0} ${y0 - 0.0015},${x0} ${y0})))`;
      const id = (await one(sql`INSERT INTO pastures (farm_id, name, paddock_number, area, status)
        VALUES (${farmId}, ${`TEST P${i + 1}`}, ${i + 1}, 3, 'available') RETURNING id`)).id;
      await systemDb.execute(sql`INSERT INTO paddock_boundaries (farm_id, pasture_id, geom, area_ha, change_note, created_by)
        VALUES (${farmId}, ${id}, ST_GeogFromText(${`SRID=4326;${wkt}`}), 2.9, 'TEST', ${ownerId})`);
      const { x } = await one(sql`SELECT ST_XMin(ST_Transform(ST_GeomFromText(${wkt}, 4326), 32760)) AS x`);
      paddocks.push({ id, name: `TEST P${i + 1}`, minX: Number(x) });
    }
    // Three TEST images with walks within 3 days, and a newer one after the last walk
    const ndvi: Record<string, number[]> = {
      TESTS2_A: [0.40, 0.55, 0.62, 0.70], TESTS2_B: [0.45, 0.50, 0.66, 0.74], TESTS2_C: [0.38, 0.58, 0.60, 0.78], TESTS2_D: [0.52, 0.52, 0.52, 0.52],
    };
    const dates: Record<string, string> = { TESTS2_A: '2026-10-05', TESTS2_B: '2026-10-20', TESTS2_C: '2026-11-04', TESTS2_D: '2026-11-25' };
    const cloud: Record<string, number> = { TESTS2_A: 12.5, TESTS2_B: 30, TESTS2_C: 5, TESTS2_D: 41.2 };
    const walked = (v: number, i: number) => Math.round(1000 + 2500 * v + (i % 2 ? 60 : -60)); // TEST covers, a little noise
    for (const scene of ['TESTS2_A', 'TESTS2_B', 'TESTS2_C']) {
      for (let i = 0; i < 4; i++) {
        // P4 was cloudy in image B (only half clear): that pair doesn't count
        await systemDb.execute(sql`INSERT INTO pasture_cover_measurements (pasture_id, measurement_date, cover_kg_dm_ha)
          VALUES (${paddocks[i].id}, ${addDays(dates[scene], i % 3 - 1)}, ${walked(ndvi[scene][i], i)})`);
      }
    }
    const walksBefore = (await one(sql`SELECT count(*)::int AS n FROM pasture_cover_measurements WHERE farm_id = ${farmId}`)).n;
    let searched: number[] = [];
    useImagerySource({
      async search(bbox) {
        searched = bbox;
        return Object.keys(ndvi).map(id => ({
          id, imageAt: `${dates[id]}T22:20:00Z`, cloudCover: cloud[id], epsg: 32760,
          bands: {} as any,
        }));
      },
      async read(scene, polygons) {
        const minX = Math.min(...polygons.flatMap(p => p[0].map(c => c[0])));
        const i = paddocks.findIndex(p => Math.abs(p.minX - minX) < 1);
        const clearShare = scene.id === 'TESTS2_B' && i === 3 ? 0.5 : 0.98;
        return { pixels: 290, clear: Math.round(290 * clearShare), ndvi: ndvi[scene.id][i] };
      },
    });
    try {
      // Off until the owner turns it on; only the owner can
      expect((await request(app).post('/api/satellite/refresh').set(as(owner))).status).toBe(409);
      expect((await request(app).put('/api/satellite/settings').set(as(worker)).send({ enabled: true })).status).toBe(403);
      expect((await request(app).put('/api/satellite/settings').set(as(owner)).send({ enabled: true })).status).toBe(200);
      expect((await request(app).post('/api/satellite/refresh').set(as(worker))).status).toBe(403);
      const refreshed = await request(app).post('/api/satellite/refresh').set(as(owner)).send({ days: 120 });
      expect(refreshed.status).toBe(200);
      expect(refreshed.body).toMatchObject({ found: 4, read: 4, readings: 16 });
      // Only the rectangle around the paddocks was sent
      expect(searched.map(v => Number(v.toFixed(4)))).toEqual([175.31, -37.7915, 175.3195, -37.79]);
      // An image is read once
      expect((await request(app).post('/api/satellite/refresh').set(as(owner)).send({ days: 120 })).body).toMatchObject({ read: 0 });

      const view = (await request(app).get('/api/satellite').set(as(worker))).body as SatelliteView;
      expect(view.enabled).toBe(true);
      expect(view.lastImage).toMatchObject({ sceneId: 'TESTS2_D', cloudCover: 41.2 });
      // 4 paddocks × 3 images, less P4's cloudy one
      expect(view.pairs).toHaveLength(11);
      expect(view.calibration.ok).toBe(true);
      const cal = (view.calibration as any).calibration;
      expect(cal.pairs).toBe(11);
      expect(cal.slope).toBeGreaterThan(2000);
      expect(cal.slope).toBeLessThan(3000);
      expect(cal.meanAbsError).toBeGreaterThan(0);
      expect(cal.meanAbsError).toBeLessThan(150);
      // Each paddock shows its newest image (D, after the last walk) as an estimate, with its date and cloud
      for (const p of view.paddocks) {
        expect(p.latest).toMatchObject({ imageDate: '2026-11-26', sceneCloud: 41.2, ndvi: 0.52 });
        expect(p.latest!.estimate).toBe(Math.max(0, Math.round((cal.intercept + cal.slope * 0.52) / 10) * 10));
        expect(p.fillsGap).toBe(true);
      }
      // Walks are never written; another farm sees nothing
      expect((await one(sql`SELECT count(*)::int AS n FROM pasture_cover_measurements WHERE farm_id = ${farmId}`)).n).toBe(walksBefore);
      const theirs = (await request(app).get('/api/satellite').set(as(other))).body as SatelliteView;
      expect(theirs.paddocks).toEqual([]);
      expect(theirs.lastImage).toBeNull();
    } finally {
      useImagerySource(null);
    }
  });
});
