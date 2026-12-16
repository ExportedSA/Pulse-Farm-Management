// Health and safety (build guide S1-S4), against TEST farms.
//
// Builds the real API in-process against the database in .env:
//   S1 giving a spray job to a TEST worker without a current agrichemical competency warns (and an
//      expired one warns too); a meeting action becomes a job; both show in the safety report.
//   S2 the emergency plan is saved by the owner, read by staff, has the map's assembly points, and is
//      what a visitor sees at check-in.
//   S4 a TEST contractor checks in (QR code, and by location inside the boundary), acknowledges the
//      hazards near the paddock they're going to, does the first-visit induction, is on the on-site
//      list, gets the sign-out reminder and signs out.
//   S3 a TEST worker clocks in, shares their location after the (TEST) notice, misses a lone-worker
//      check-in, and the manager gets an alert with their last location; an SOS sends the location;
//      a broadcast reaches every TEST person on site, staff and visitors; old locations are deleted.
// Plus who can change what, and that another farm sees none of it. TEST rows are removed at the end.
// TEST people have no phone numbers and texts are caught, so nothing is sent.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { addDays } from '../../shared/nait-rules';

// The real notice wording isn't in Pulse yet: these tests use TEST wording
vi.mock('@shared/location-notice', () => ({ LOCATION_NOTICE: { version: 'TEST-1', text: 'TEST notice for staff' } }));
// Texts are caught here, never sent
const texts = vi.hoisted(() => [] as { phone: string; message: string }[]);
vi.mock('../../server/services/notifications', async importOriginal => ({
  ...(await importOriginal<any>()),
  sendSmsNotification: async (phone: string, message: string) => { texts.push({ phone, message }); return true; },
}));

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());

describe.skipIf(!live)('health and safety', { timeout: 120_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', worker = '', other = '';
  let ownerId = '', workerId = '', otherId = '';
  let farmId = '', otherFarm = '';

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const all = async (q: any) => ((await systemDb.execute(q)) as any).rows as any[];
  const code = `TS${Date.now().toString(36).toUpperCase()}`.slice(0, 12);
  let paddockId = '', nearHazard = '', farHazard = '', looseHazard = '';
  let signInId = '';
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function member(farm: string, role: string, name: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const id = (await one(sql`INSERT INTO users (name, email, password)
      VALUES (${name}, ${`test-safety-${role}-${Date.now()}-${people.length}@example.test`}, 'x') RETURNING id`)).id;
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
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Safety Farm') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Safety Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    ({ id: ownerId, token: owner } = await member(farmId, 'owner', 'TEST Safety Owner'));
    ({ id: workerId, token: worker } = await member(farmId, 'worker', 'TEST Safety Worker'));
    ({ id: otherId, token: other } = await member(otherFarm, 'owner', 'TEST Other Owner'));
  });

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
      await systemDb.execute(sql`DELETE FROM qr_codes WHERE code = ${code}`).catch(() => {});
      for (const id of people) {
        await systemDb.execute(sql`DELETE FROM notifications WHERE user_id = ${id}`).catch(() => {});
        await systemDb.execute(sql`DELETE FROM users WHERE id = ${id}`);
      }
    }
  }, 120_000);

  it('S1: a spray job given to a worker without a current agrichemical competency warns', async () => {
    // The farm's own list, starting from the examples
    const examples = await request(app).post('/api/safety/competencies/examples').set(as(owner));
    expect(examples.status).toBe(201);
    expect(examples.body.map((c: any) => c.name)).toEqual(['Quad bike', 'Chainsaw', 'Agrichemicals', 'Tractor']);
    expect((await request(app).post('/api/safety/competencies').set(as(worker)).send({ name: 'TEST Welding' })).status).toBe(403);
    const list = (await request(app).get('/api/safety/competencies').set(as(worker))).body;
    const agri = list.find((c: any) => c.name === 'Agrichemicals');
    const quad = list.find((c: any) => c.name === 'Quad bike');
    expect(agri.jobCategories).toEqual(['spray']);
    // A duplicate name is refused
    expect((await request(app).post('/api/safety/competencies').set(as(owner)).send({ name: 'quad bike' })).status).toBe(409);

    // A spray job given to the worker, who has no agrichemical training: it's made, with a warning
    const spray = await request(app).post('/api/jobs').set(as(owner)).send({
      title: 'TEST Spray thistles', description: 'TEST', category: 'spray', assignedTo: [workerId], startDate: today,
    });
    expect(spray.status).toBe(201);
    expect(spray.body.competencyWarnings).toEqual(['TEST Safety Worker has no Agrichemicals competency recorded']);
    // The form's check says the same before saving
    const check = (await request(app).post('/api/safety/competencies/check').set(as(owner))
      .send({ userIds: [workerId, ownerId], category: 'spray' })).body;
    expect(check.needed.map((c: any) => c.name)).toEqual(['Agrichemicals']);
    expect(check.gaps.map((g: any) => g.personName).sort()).toEqual(['TEST Safety Owner', 'TEST Safety Worker']);

    // Expired training still warns, with the date
    const expired = addDays(today, -1);
    const old = await request(app).post('/api/safety/training').set(as(owner)).send({
      userId: workerId, course: 'TEST Growsafe', provider: 'TEST Provider', completedOn: addDays(today, -1000), expiresOn: expired, competencyId: agri.id,
    });
    expect(old.status).toBe(201);
    const again = await request(app).patch(`/api/jobs/${spray.body.id}`).set(as(owner)).send({ assignedTo: [workerId] });
    expect(again.body.competencyWarnings).toEqual([`TEST Safety Worker's Agrichemicals competency expired on ${expired}`]);

    // Current training: no warning. A competency picked on a job warns for anyone without it.
    expect((await request(app).post('/api/safety/training').set(as(owner)).send({
      userId: workerId, course: 'TEST Growsafe renewal', completedOn: today, expiresOn: addDays(today, 365 * 5), competencyId: agri.id,
    })).status).toBe(201);
    const fine = await request(app).patch(`/api/jobs/${spray.body.id}`).set(as(owner)).send({ assignedTo: [workerId] });
    expect(fine.body.competencyWarnings).toEqual([]);
    const quadJob = await request(app).post('/api/jobs').set(as(owner)).send({
      title: 'TEST Check fences', description: 'TEST', assignedTo: [workerId], requiredCompetencyId: quad.id, startDate: today,
    });
    expect(quadJob.body.requiredCompetencyId).toBe(quad.id);
    expect(quadJob.body.competencyWarnings).toEqual(['TEST Safety Worker has no Quad bike competency recorded']);

    // The worker sees only their own training; another farm's competency can't be put on a job
    const mine = (await request(app).get('/api/safety/training').set(as(worker))).body;
    expect(mine.map((t: any) => t.course).sort()).toEqual(['TEST Growsafe', 'TEST Growsafe renewal']);
    expect(mine.find((t: any) => t.course === 'TEST Growsafe').state).toBe('expired');
    const otherList = (await request(app).post('/api/safety/competencies/examples').set(as(other))).body;
    expect((await request(app).post('/api/jobs').set(as(owner)).send({
      title: 'TEST Bad', description: 'TEST', assignedTo: [workerId], requiredCompetencyId: otherList[0].id, startDate: today,
    })).status).toBe(400);
    expect((await request(app).get('/api/safety/training').set(as(other))).body).toEqual([]);
    // Training can't be recorded for someone on another farm
    expect((await request(app).post('/api/safety/training').set(as(owner)).send({
      userId: otherId, course: 'TEST', completedOn: today,
    })).status).toBe(404);
  });

  it('S1: a meeting action becomes a job, and the report shows training coverage and the meeting log', async () => {
    const hazard = await request(app).post('/api/compliance/hazards').set(as(owner)).send({ title: 'TEST Effluent pond edge', type: 'effluent', riskLevel: 4 });
    expect(hazard.status).toBe(201);
    expect((await request(app).post('/api/safety/meetings').set(as(worker)).send({ heldOn: today, topics: 'TEST' })).status).toBe(403);
    const meeting = await request(app).post('/api/safety/meetings').set(as(owner)).send({
      heldOn: today, topics: 'TEST Spraying near the races', attendeeIds: [ownerId, workerId], otherAttendees: 'TEST Contractor Sam',
      hazardIds: [hazard.body.id], actions: [{ title: 'TEST Fence the pond edge', assignedTo: [workerId], dueDate: addDays(today, 7) }],
    });
    expect(meeting.status).toBe(201);
    expect(meeting.body.jobs).toHaveLength(1);
    const jobId = meeting.body.jobs[0].id;
    const job = (await request(app).get('/api/jobs').set(as(worker))).body.find((j: any) => j.id === jobId);
    expect(job).toMatchObject({ title: 'TEST Fence the pond edge', category: 'safety', assignedTo: [workerId], status: 'pending' });
    // Another farm's people and hazards can't be put on a meeting
    expect((await request(app).post('/api/safety/meetings').set(as(owner)).send({ heldOn: today, topics: 'TEST', attendeeIds: [otherId] })).status).toBe(400);
    expect((await request(app).get('/api/safety/meetings').set(as(other))).body).toEqual([]);

    const report = (await request(app).get('/api/reports/safety').set(as(owner))).body;
    const agri = report.training.competencies.find((c: any) => c.name === 'Agrichemicals');
    expect(agri).toMatchObject({ current: 1, none: 1 });
    expect(agri.people.find((p: any) => p.name === 'TEST Safety Owner').state).toBe('none');
    expect(report.training.expiring.map((t: any) => t.course)).toContain('TEST Growsafe');
    expect(report.meetings).toHaveLength(1);
    expect(report.meetings[0]).toMatchObject({
      topics: 'TEST Spraying near the races', attendees: ['TEST Safety Owner', 'TEST Safety Worker', 'TEST Contractor Sam'],
      hazards: ['TEST Effluent pond edge'], actions: [{ id: jobId, title: 'TEST Fence the pond edge', status: 'open' }],
    });
  });

  // A paddock (a 200 m square near Hamilton), the farm boundary around it, and hazards near and far
  const square = (lng: number, lat: number, d: number) => JSON.stringify({ type: 'Polygon', coordinates: [[
    [lng, lat], [lng + d, lat], [lng + d, lat + d], [lng, lat + d], [lng, lat]]] });
  async function mapTheFarm() {
    await request(app).get('/api/farm-map').set(as(owner));
    // The S1 meeting's hazard isn't on the map, so it would show to every visitor: resolved here
    await systemDb.execute(sql`UPDATE farm_hazards SET status = 'resolved' WHERE farm_id = ${farmId}`);
    paddockId = (await one(sql`INSERT INTO pastures (farm_id, name, paddock_number, area) VALUES (${farmId}, 'TEST Pdk 7', 7, 4) RETURNING id`)).id;
    await systemDb.execute(sql`INSERT INTO paddock_boundaries (farm_id, pasture_id, geom, area_ha, change_note, created_by)
      VALUES (${farmId}, ${paddockId}, ST_GeomFromGeoJSON(${square(175.3, -37.8, 0.002)})::geography, 4, 'TEST', ${ownerId})`);
    const boundaryLayer = (await one(sql`SELECT id FROM map_layers WHERE farm_id = ${farmId} AND key = 'boundary'`)).id;
    const poiLayer = (await one(sql`SELECT id FROM map_layers WHERE farm_id = ${farmId} AND key = 'poi'`)).id;
    await systemDb.execute(sql`INSERT INTO map_features (farm_id, layer_id, kind, name, geom, created_by)
      VALUES (${farmId}, ${boundaryLayer}, 'polygon', 'TEST boundary', ST_GeomFromGeoJSON(${square(175.29, -37.81, 0.03)})::geography, ${ownerId})`);
    await systemDb.execute(sql`INSERT INTO map_features (farm_id, layer_id, kind, name, properties, geom, created_by)
      VALUES (${farmId}, ${poiLayer}, 'point', 'TEST Front gate assembly', ${JSON.stringify({ poiType: 'assembly_point' })}::jsonb,
        ST_GeomFromGeoJSON(${JSON.stringify({ type: 'Point', coordinates: [175.301, -37.799] })})::geography, ${ownerId})`);
    const hazard = async (title: string, point: [number, number] | null) => (await request(app).post('/api/compliance/hazards').set(as(owner)).send({
      title, type: 'terrain', riskLevel: 3, ...(point ? { geometry: { type: 'Point', coordinates: point } } : {}),
    })).body.id;
    nearHazard = await hazard('TEST Tomo by the trough', [175.3025, -37.799]);   // ~200 m from the paddock edge
    farHazard = await hazard('TEST River bank', [175.32, -37.79]);              // ~1.7 km away
    looseHazard = await hazard('TEST Bull in the mob', null);                  // not on the map: shown to everyone
  }

  it('S2: the owner writes the emergency plan; staff read it with the assembly points on the map', async () => {
    await mapTheFarm();
    const plan = {
      contacts: [{ name: 'TEST Owner', role: 'Owner', phone: '000 0000' }],
      procedures: { fire: 'TEST Call 111, then meet at the front gate.', effluent_pond: 'TEST Close the pond valve.', injury: 'TEST First aid kit is in the shed.' },
      medical: { name: 'TEST Medical Centre', phone: '000 0001', address: 'TEST Road' },
    };
    expect((await request(app).put('/api/safety/emergency-plan').set(as(worker)).send(plan)).status).toBe(403);
    expect((await request(app).put('/api/safety/emergency-plan').set(as(owner)).send({ ...plan, contacts: [{ name: 'TEST' }] })).status).toBe(400);
    expect((await request(app).put('/api/safety/emergency-plan').set(as(owner)).send(plan)).status).toBe(200);
    const read = (await request(app).get(`/api/safety/emergency-plan?farm=${farmId}`).set(as(worker))).body;
    expect(read).toMatchObject({ contacts: plan.contacts, procedures: plan.procedures, medical: { name: 'TEST Medical Centre' }, saved: true });
    expect(read.points).toEqual([expect.objectContaining({ name: 'TEST Front gate assembly', type: 'assembly_point' })]);
    // Another farm's copy is never handed over under this farm's name
    expect((await request(app).get(`/api/safety/emergency-plan?farm=${otherFarm}`).set(as(owner))).status).toBe(409);
    expect((await request(app).get('/api/safety/emergency-plan').set(as(other))).body.saved).toBe(false);
  });

  it('S4: a contractor checks in from a phone, acknowledges the hazards, is on the on-site list, is reminded and signs out', async () => {
    await systemDb.execute(sql`INSERT INTO qr_codes (farm_id, code, location_name, farm_name, created_by)
      VALUES (${farmId}, ${code}, 'TEST Front gate', 'TEST Safety Farm', ${ownerId})`);
    await systemDb.execute(sql`INSERT INTO contractors (farm_id, company_name, contact_name, pre_qualification_status, pre_qualification_expiry_date)
      VALUES (${farmId}, 'TEST Spraying Ltd', 'TEST Sam', 'approved', ${addDays(today, 90)})`);
    const doc = await request(app).post('/api/compliance/documents').set(as(owner)).send({ title: 'TEST Farm induction', docType: 'induction', notes: 'TEST Read me' });
    expect(doc.status).toBe(201);

    // No sign-in needed: what the phone sees at the gate
    const site = await request(app).get(`/api/visitor/checkin/site/${code}`);
    expect(site.status).toBe(200);
    expect(site.body.farmName).toBe('TEST Safety Farm');
    expect(site.body.plan.procedures.fire).toMatch(/front gate/);
    expect(site.body.induction.map((d: any) => d.title)).toEqual(['TEST Farm induction']);
    expect(site.body.paddocks.map((p: any) => p.name)).toEqual(['TEST Pdk 7']);
    expect((await request(app).get('/api/visitor/checkin/site/NOSUCHCODE')).status).toBe(404);

    // Hazards near the paddock they're going to (and those not on the map), not the far one
    const near = (await request(app).post(`/api/visitor/checkin/site/${code}/hazards`).send({ pastureId: paddockId })).body;
    expect(near.map((h: any) => h.id).sort()).toEqual([nearHazard, looseHazard].sort());

    // By location: inside the boundary finds the farm; outside finds nothing
    expect((await request(app).post('/api/visitor/checkin/locate').send({ lat: -37.799, lng: 175.301 })).body.farms)
      .toEqual([{ code, farmName: 'TEST Safety Farm', locationName: 'TEST Front gate' }]);
    expect((await request(app).post('/api/visitor/checkin/locate').send({ lat: -36.85, lng: 174.76 })).body.farms).toEqual([]);

    const base = {
      name: 'TEST Contractor Sam', company: 'TEST Spraying Ltd', purpose: 'Spraying', contractor: true,
      destinationPastureId: paddockId, biosecurityAcknowledged: true, planShown: true, method: 'location', lat: -37.799, lng: 175.301,
      email: 'test-contractor-sam@example.test',
    };
    expect((await request(app).post(`/api/visitor/checkin/first-visit`).send({})).status).toBe(404);
    expect((await request(app).post(`/api/visitor/checkin/site/${code}/first-visit`).send({ email: base.email })).body.firstVisit).toBe(true);
    // Every hazard near where they're going has to be acknowledged
    let r = await request(app).post(`/api/visitor/checkin/site/${code}`).send({ ...base, hazardIds: [nearHazard], inductionCompleted: true });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/TEST Bull in the mob/);
    // First visit: the induction first
    r = await request(app).post(`/api/visitor/checkin/site/${code}`).send({ ...base, hazardIds: [nearHazard, looseHazard] });
    expect(r.body.error).toMatch(/induction/);
    // Outside the boundary can't check in by location
    r = await request(app).post(`/api/visitor/checkin/site/${code}`).send({ ...base, hazardIds: [nearHazard, looseHazard], inductionCompleted: true, lat: -36.85, lng: 174.76 });
    expect(r.status).toBe(400);
    r = await request(app).post(`/api/visitor/checkin/site/${code}`).send({
      ...base, hazardIds: [nearHazard, looseHazard], inductionCompleted: true, expectedOutAt: new Date(Date.now() + 4 * 3600_000).toISOString(),
    });
    expect(r.status).toBe(201);
    expect(r.body.contractor).toMatchObject({ matched: true, prequalified: true });
    signInId = r.body.signInId;
    const saved = await one(sql`SELECT hazards_acknowledged, induction_completed, plan_shown, contractor_id, check_in_method, destination_pasture_id FROM visitor_sign_ins WHERE id = ${signInId}`);
    expect(saved).toMatchObject({ induction_completed: true, plan_shown: true, check_in_method: 'location', destination_pasture_id: paddockId });
    expect(saved.contractor_id).toBeTruthy();
    expect(saved.hazards_acknowledged.map((h: any) => h.id).sort()).toEqual([nearHazard, looseHazard].sort());
    // Second visit: no induction asked for
    expect((await request(app).post(`/api/visitor/checkin/site/${code}/first-visit`).send({ email: base.email })).body.firstVisit).toBe(false);

    // On the farm's live list (owners and managers only, and only this farm's)
    const list = (await request(app).get('/api/safety/on-site').set(as(owner))).body;
    expect(list.visitors.map((v: any) => v.name)).toEqual(['TEST Contractor Sam']);
    expect(list.visitors[0]).toMatchObject({ destinationName: 'TEST Pdk 7', contractorName: 'TEST Spraying Ltd', isContractor: true, hazardsAcknowledged: 2 });
    expect(list.visitors[0].phone).toBeUndefined();
    expect((await request(app).get('/api/safety/on-site').set(as(worker))).status).toBe(403);
    expect((await request(app).get('/api/safety/on-site').set(as(other))).body.visitors).toEqual([]);

    // A visitor who doesn't sign out by the time they gave is reminded (once), and the managers told
    const late = await request(app).post(`/api/visitor/checkin/site/${code}`).send({
      name: 'TEST Visitor Lee', purpose: 'Delivery', biosecurityAcknowledged: true, planShown: true, hazardIds: [nearHazard, farHazard, looseHazard],
      inductionCompleted: true, expectedOutAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(late.status).toBe(201);
    const { runSignOutReminders } = await import('../../server/domain/check-in');
    await runSignOutReminders();
    await runSignOutReminders();
    expect((await request(app).get(`/api/visitor/checkin/status/${late.body.signInId}`)).body.signOutDue).toBe(true);
    const told = await all(sql`SELECT title FROM notifications WHERE user_id = ${ownerId} AND type = 'visitor_sign_out_due'`);
    expect(told).toHaveLength(1);
    expect((await request(app).post(`/api/visitor/checkin/signout/${late.body.signInId}`)).status).toBe(200);
  });

  it('S3: a lone worker misses a check-in and the manager gets an alert with their last location', async () => {
    // The owner has a TEST phone so the text path runs (texts are caught above)
    await systemDb.execute(sql`INSERT INTO staff_profiles (farm_id, user_id, phone) VALUES (${farmId}, ${ownerId}, '+64 00 000 0000')`);

    // Off until the owner sets a retention period; then each person opts in after the notice
    expect((await request(app).put('/api/safety/location/settings').set(as(owner)).send({ enabled: true, retentionDays: null })).status).toBe(400);
    expect((await request(app).put('/api/safety/location/settings').set(as(worker)).send({ enabled: true, retentionDays: 30 })).status).toBe(403);
    expect((await request(app).put('/api/safety/location/settings').set(as(owner)).send({ enabled: true, retentionDays: 30 })).body)
      .toEqual({ enabled: true, retentionDays: 30 });
    let me = (await request(app).get('/api/safety/location').set(as(worker))).body;
    expect(me).toMatchObject({ noticeReady: true, farmEnabled: true, sharing: false, clockedIn: false, notice: { version: 'TEST-1' } });
    expect((await request(app).post('/api/safety/location/consent').set(as(worker)).send({ noticeVersion: 'OLD' })).status).toBe(409);
    expect((await request(app).post('/api/safety/location/consent').set(as(worker)).send({ noticeVersion: 'TEST-1' })).body.sharing).toBe(true);
    // Not clocked in: not kept
    expect((await request(app).post('/api/safety/location').set(as(worker)).send({ lat: -37.799, lng: 175.301 })).body.stored).toBe(false);
    expect((await request(app).post('/api/safety/lone-worker/start').set(as(worker)).send({ intervalMinutes: 30 })).status).toBe(409);

    // Clocked in: kept, and the lone-worker timer runs
    expect((await request(app).post('/api/timesheets/clock-in').set(as(worker)).send({})).status).toBe(201);
    expect((await request(app).post('/api/safety/location').set(as(worker)).send({ lat: -37.7991, lng: 175.3012, accuracyM: 8 })).body.stored).toBe(true);
    expect((await request(app).post('/api/safety/lone-worker/start').set(as(worker)).send({ intervalMinutes: 30 })).body.timer.intervalMinutes).toBe(30);
    const { runSafetyChecks } = await import('../../server/domain/safety-live');
    await runSafetyChecks();
    expect(await all(sql`SELECT id FROM safety_alerts WHERE farm_id = ${farmId}`)).toHaveLength(0);

    // The check-in is missed: one alert, with the last location, in Pulse and by text
    await systemDb.execute(sql`UPDATE lone_worker_sessions SET next_due_at = (now() AT TIME ZONE 'UTC') - interval '1 minute' WHERE farm_id = ${farmId}`);
    texts.length = 0;
    await runSafetyChecks();
    await runSafetyChecks();
    const alerts = (await request(app).get('/api/safety/alerts').set(as(owner))).body;
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ kind: 'overdue', name: 'TEST Safety Worker', lat: -37.7991, lng: 175.3012 });
    const note = await one(sql`SELECT title, message, priority FROM notifications WHERE user_id = ${ownerId} AND type = 'lone_worker_overdue'`);
    expect(note.title).toBe('TEST Safety Worker missed a check-in');
    expect(note.message).toContain('-37.799100,175.301200');
    expect(texts).toEqual([{ phone: '+64 00 000 0000', message: expect.stringContaining('missed a check-in') }]);
    expect((await request(app).get('/api/safety/on-site').set(as(owner))).body.staff).toEqual([
      expect.objectContaining({ name: 'TEST Safety Worker', sharing: true, location: expect.objectContaining({ lat: -37.7991 }), loneWorker: expect.objectContaining({ overdue: true }) }),
    ]);
    // They check in: the alert is dealt with
    await request(app).post('/api/safety/lone-worker/ok').set(as(worker));
    expect((await request(app).get('/api/safety/alerts').set(as(owner))).body[0].resolvedAt).toBeTruthy();

    // SOS sends where they are
    const sosSent = await request(app).post('/api/safety/sos').set(as(worker)).send({ location: { lat: -37.8, lng: 175.302 }, message: 'TEST Hurt my leg' });
    expect(sosSent.status).toBe(201);
    expect((await one(sql`SELECT message FROM notifications WHERE user_id = ${ownerId} AND type = 'safety_sos'`)).message)
      .toMatch(/TEST Hurt my leg.*-37\.800000,175\.302000/);

    // A broadcast reaches everyone on site: the clocked-in worker and the checked-in contractor
    expect((await request(app).post('/api/safety/broadcast').set(as(worker)).send({ message: 'TEST' })).status).toBe(403);
    const sent = await request(app).post('/api/safety/broadcast').set(as(owner)).send({ message: 'TEST Fire near the effluent pond. Go to the front gate.' });
    expect(sent.body).toMatchObject({ staff: 1, visitors: 1 });
    const status = (await request(app).get(`/api/visitor/checkin/status/${signInId}`)).body;
    expect(status.broadcasts).toEqual([expect.objectContaining({ message: 'TEST Fire near the effluent pond. Go to the front gate.', isNew: true })]);
    expect((await one(sql`SELECT message FROM notifications WHERE user_id = ${workerId} AND type = 'safety_broadcast'`)).message).toMatch(/TEST Fire/);
    const log = (await request(app).get('/api/safety/broadcasts').set(as(owner))).body;
    expect(log[0].recipients.map((r: any) => r.name).sort()).toEqual(['TEST Contractor Sam', 'TEST Safety Worker']);

    // The contractor signs out and is off the list
    expect((await request(app).post(`/api/visitor/checkin/signout/${signInId}`)).status).toBe(200);
    expect((await request(app).get('/api/safety/on-site').set(as(owner))).body.visitors).toEqual([]);

    // Locations older than the owner's retention period are deleted
    await systemDb.execute(sql`INSERT INTO staff_locations (farm_id, user_id, recorded_at, lat, lng) VALUES (${farmId}, ${workerId}, (now() AT TIME ZONE 'UTC') - interval '31 days', -37.8, 175.3)`);
    await runSafetyChecks();
    expect(await all(sql`SELECT id FROM staff_locations WHERE farm_id = ${farmId} AND recorded_at < (now() AT TIME ZONE 'UTC') - interval '30 days'`)).toHaveLength(0);
    expect(await all(sql`SELECT id FROM staff_locations WHERE farm_id = ${farmId}`)).toHaveLength(1);

    // Clocked out: nothing kept, and the timer stops
    expect((await request(app).post('/api/timesheets/clock-out').set(as(worker)).send({})).status).toBe(200);
    expect((await request(app).post('/api/safety/location').set(as(worker)).send({ lat: -37.8, lng: 175.3 })).body.stored).toBe(false);
    await runSafetyChecks();
    expect((await request(app).get('/api/safety/lone-worker').set(as(worker))).body.timer).toBeNull();
  });
});
