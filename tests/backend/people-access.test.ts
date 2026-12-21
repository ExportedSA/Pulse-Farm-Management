// People and access (build guide P1-P2), against TEST farms.
//
// Builds the real API in-process against the database in .env:
//   P1 the farm sets what spraying contractors must give; a TEST contractor fills in the form from
//      the emailed link (no sign-in) and uploads their insurance; the owner approves them; they can
//      be given a job; once their insurance has expired a job assignment is refused with the reason,
//      check-in is refused, and the expiry reminder goes to the contractor (once).
//   P2 a TEST accountant invited with an end date joins and sees only the stock report and
//      financials; every view is in the activity log; the access stops working on its end date and
//      when the owner revokes it. A TEST vet authorises a treatment plan; nobody else can.
// Emails are caught here, never sent. TEST rows are removed at the end.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { addDays } from '../../shared/nait-rules';

const emails = vi.hoisted(() => [] as { to: string; subject: string; text?: string }[]);
vi.mock('../../server/services/email-service', async importOriginal => {
  const original = await importOriginal<any>();
  original.emailService.sendEmail = async (o: any) => { emails.push({ to: o.to, subject: o.subject, text: o.text }); return { success: true }; };
  return original;
});

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());
const linkIn = (text: string | undefined, path: string) => text?.match(new RegExp(`/${path}/([A-Za-z0-9_-]+)`))?.[1] ?? '';

describe.skipIf(!live)('people and access', { timeout: 120_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', other = '';
  let farmId = '', otherFarm = '';
  const stamp = Date.now();
  const contractorEmail = `test-p1-contractor-${stamp}@example.test`;

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function member(farm: string, role: string, name: string, email = `test-p-${role}-${stamp}-${people.length}@example.test`) {
    const { generateToken } = await import('../../server/middleware/auth');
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
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST People Farm') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST People Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    ({ token: owner } = await member(farmId, 'owner', 'TEST People Owner'));
    ({ token: other } = await member(otherFarm, 'owner', 'TEST Other Owner'));
  });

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

  it('P1: a contractor pre-qualifies from the emailed link; expired insurance blocks a job with the reason', async () => {
    // What the farm asks of spraying contractors (and a question for every contractor)
    const insurance = await request(app).post('/api/contractors/meta/requirements').set(as(owner))
      .send({ serviceType: 'spraying', kind: 'document', label: 'TEST Public liability insurance', documentType: 'insurance' });
    expect(insurance.status).toBe(201);
    const question = await request(app).post('/api/contractors/meta/requirements').set(as(owner))
      .send({ kind: 'question', label: 'TEST Who supervises your staff on site?' });
    expect(question.status).toBe(201);
    await request(app).post('/api/contractors/meta/requirements').set(as(owner))
      .send({ serviceType: 'fencing', kind: 'document', label: 'TEST Fencing only', documentType: 'certificate' });

    const created = await request(app).post('/api/contractors').set(as(owner)).send({
      companyName: 'TEST Spraying Co', contactName: 'TEST Pat', email: contractorEmail, serviceType: 'spraying',
    });
    expect(created.status).toBe(201);
    const contractorId = created.body.id;
    expect(created.body.prequalTokenHash).toBeUndefined();

    // Nothing sent yet: can't approve, and says why
    const early = await request(app).put(`/api/contractors/${contractorId}/approve`).set(as(owner));
    expect(early.status).toBe(409);
    expect(early.body.error).toContain('No TEST Public liability insurance');

    // The link is emailed to the contractor
    const sent = await request(app).post(`/api/contractors/${contractorId}/form-link`).set(as(owner));
    expect(sent.status).toBe(200);
    expect(sent.body.emailSent).toBe(true);
    const mail = emails.find(e => e.to === contractorEmail)!;
    expect(mail.subject).toBe('Pre-qualify to work at TEST People Farm');
    const token = linkIn(mail.text, 'contractor-form');
    expect(token).toBeTruthy();

    // The contractor opens it with no sign-in: only what applies to spraying
    const form = await request(app).get(`/api/contractor-form/${token}`);
    expect(form.status).toBe(200);
    expect(form.body.farmName).toBe('TEST People Farm');
    expect(form.body.requirements.map((r: any) => r.label).sort()).toEqual(['TEST Public liability insurance', 'TEST Who supervises your staff on site?']);
    expect((await request(app).get('/api/contractor-form/not-a-real-token')).status).toBe(404);

    // Missing the document: refused with what's missing
    const missing = await request(app).post(`/api/contractor-form/${token}`).field(`answer_${question.body.id}`, 'TEST Pat');
    expect(missing.status).toBe(400);
    expect(missing.body.error).toContain('Upload your TEST Public liability insurance');

    // Complete
    const done = await request(app).post(`/api/contractor-form/${token}`)
      .field('contactName', 'TEST Pat Contractor')
      .field(`answer_${question.body.id}`, 'TEST Pat, always')
      .field(`expiry_${insurance.body.id}`, addDays(today, 200))
      .attach(`file_${insurance.body.id}`, Buffer.from('%PDF-1.4 TEST insurance'), { filename: 'test-insurance.pdf', contentType: 'application/pdf' });
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('submitted');
    const saved = await one(sql`SELECT pre_qualification_status AS s, contact_name AS n, insurance_expiry_date::text AS ins FROM contractors WHERE id = ${contractorId}`);
    expect(saved).toEqual({ s: 'submitted', n: 'TEST Pat Contractor', ins: addDays(today, 200) });

    // The owner approves; the contractor's sign-in (same email) can now be given a job
    const approved = await request(app).put(`/api/contractors/${contractorId}/approve`).set(as(owner));
    expect(approved.status).toBe(200);
    expect(approved.body.preQualificationStatus).toBe('approved');
    const { id: contractorUser } = await member(farmId, 'contractor', 'TEST Pat Contractor', contractorEmail);
    const job = await request(app).post('/api/jobs').set(as(owner)).send({ title: 'TEST Spray gorse', description: 'TEST', assignedTo: [contractorUser], startDate: today });
    expect(job.status).toBe(201);
    expect((await request(app).get(`/api/contractors/${contractorId}/eligibility`).set(as(owner))).body).toEqual({ eligible: true, reasons: [] });

    // Time passes: the insurance has expired. A job assignment is refused, with the reason.
    const expired = addDays(today, -1);
    await systemDb.execute(sql`UPDATE contractor_documents SET expiry_date = ${expired}::date WHERE contractor_id = ${contractorId}`);
    const refused = await request(app).post('/api/jobs').set(as(owner)).send({ title: 'TEST Spray thistles', description: 'TEST', assignedTo: [contractorUser], startDate: today });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("TEST Pat Contractor (TEST Spraying Co) can't be given jobs");
    expect(refused.body.error).toContain('TEST Public liability insurance expired on');
    // Adding them to an existing job is refused too
    const trough = await request(app).post('/api/jobs').set(as(owner)).send({ title: 'TEST Fix trough', description: 'TEST', startDate: today });
    expect((await request(app).patch(`/api/jobs/${trough.body.id}`).set(as(owner)).send({ assignedTo: [contractorUser] })).status).toBe(409);

    // The reminder goes to the contractor, once, with a fresh link (the old one stops working)
    const { runContractorExpiryReminders } = await import('../../server/domain/contractor-prequal');
    emails.length = 0;
    await runContractorExpiryReminders(true);
    const reminder = emails.filter(e => e.to === contractorEmail);
    expect(reminder.length).toBe(1);
    expect(reminder[0].subject).toContain('Your TEST Public liability insurance has expired');
    expect(linkIn(reminder[0].text, 'contractor-form')).not.toBe(token);
    expect((await request(app).get(`/api/contractor-form/${token}`)).status).toBe(404);
    expect((await request(app).get(`/api/contractor-form/${linkIn(reminder[0].text, 'contractor-form')}`)).status).toBe(200);
    emails.length = 0;
    await runContractorExpiryReminders(true);
    expect(emails.filter(e => e.to === contractorEmail).length).toBe(0);

    // Another farm sees none of it
    expect((await request(app).get('/api/contractors/meta/requirements').set(as(other))).body.requirements).toEqual([]);
    expect((await request(app).get(`/api/contractors/${contractorId}/eligibility`).set(as(other))).status).toBe(404);
  });

  it('P2: an accountant sees only the stock report until the end date, and every view is logged', async () => {
    const accountantEmail = `test-p2-accountant-${stamp}@example.test`;
    const endsOn = addDays(today, 10);
    const invited = await request(app).post('/api/guest-access').set(as(owner)).send({ email: accountantEmail, kind: 'accountant', endsOn });
    expect(invited.status).toBe(201);
    expect((await request(app).post('/api/guest-access').set(as(owner)).send({ email: 'x@example.test', kind: 'accountant', endsOn: today })).status).toBe(400);
    const mail = emails.find(e => e.to === accountantEmail)!;
    expect(mail.text).toContain('as its accountant: The stock report and financials');
    const join = linkIn(mail.text, 'join');

    // They join with a new sign-in
    const lookup = await request(app).get(`/api/auth/invite/${join}`);
    expect(lookup.body).toMatchObject({ guestKind: 'accountant', accessEndsOn: endsOn });
    const joined = await request(app).post(`/api/auth/invite/${join}/accept`).send({ name: 'TEST Accountant', password: 'test-password-1' });
    expect(joined.status).toBe(200);
    people.push(joined.body.user.id);
    const accountant = joined.body.accessToken;

    expect((await request(app).get('/api/guest-access/me').set(as(accountant))).body).toMatchObject({ guest: true, kind: 'accountant', endsOn, active: true });
    // The stock report and financials: yes
    expect((await request(app).get('/api/stock-recon').set(as(accountant))).status).toBe(200);
    expect((await request(app).get('/api/financial/expenses').set(as(accountant))).status).toBe(200);
    // Anything else: no, and says what they can see
    const animals = await request(app).get('/api/animals').set(as(accountant));
    expect(animals.status).toBe(403);
    expect(animals.body).toMatchObject({ code: 'guest_area', error: "As the farm's accountant you see only: The stock report and financials." });
    expect((await request(app).get('/api/jobs').set(as(accountant))).status).toBe(403);
    expect((await request(app).post('/api/financial/expenses').set(as(accountant)).send({})).status).toBe(403);

    // The views are in the owner's activity log
    await new Promise(r => setTimeout(r, 500));
    const log = await request(app).get('/api/audit').query({ action: 'view', userId: joined.body.user.id }).set(as(owner));
    expect(log.status).toBe(200);
    const rows = log.body.events ?? log.body;
    expect(rows.map((e: any) => e.recordType).sort()).toEqual(['financial/expenses', 'stock-recon']);
    const list = (await request(app).get('/api/guest-access').set(as(owner))).body;
    const g = list.guests.find((x: any) => x.email === accountantEmail);
    expect(g).toMatchObject({ kind: 'accountant', endsOn, active: true, views: 2 });
    expect((await request(app).get(`/api/guest-access/${g.id}/views`).set(as(owner))).body.length).toBe(2);
    // Only the owner manages it; another farm sees none of it
    expect((await request(app).get('/api/guest-access').set(as(accountant))).status).toBe(403);
    expect((await request(app).get('/api/guest-access').set(as(other))).body.guests).toEqual([]);

    // The end date arrives: it stops working
    await systemDb.execute(sql`UPDATE farm_guest_access SET ends_on = ${today}::date WHERE id = ${g.id}`);
    const ended = await request(app).get('/api/stock-recon').set(as(accountant));
    expect(ended.status).toBe(403);
    expect(ended.body).toMatchObject({ code: 'guest_access_ended', error: `Your access to this farm ended on ${today}` });

    // Extended, it works again; revoked, it stops at once
    expect((await request(app).put(`/api/guest-access/${g.id}`).set(as(owner)).send({ endsOn })).status).toBe(200);
    expect((await request(app).get('/api/stock-recon').set(as(accountant))).status).toBe(200);
    expect((await request(app).post(`/api/guest-access/${g.id}/revoke`).set(as(owner))).status).toBe(200);
    expect((await request(app).get('/api/stock-recon').set(as(accountant))).status).toBe(403);
  });

  it('P2: the vet authorises a treatment plan; an accountant or the owner cannot', async () => {
    const { id: vetId, token: vet } = await member(farmId, 'viewer', 'TEST Vet');
    await systemDb.execute(sql`INSERT INTO farm_guest_access (farm_id, user_id, kind, ends_on) VALUES (${farmId}, ${vetId}, 'vet', ${addDays(today, 30)}::date)`);
    const product = (await one(sql`INSERT INTO products (farm_id, name, withdrawal_days) VALUES (${farmId}, 'TEST Medicine', 4) RETURNING id`)).id;

    expect((await request(app).get('/api/animals').set(as(vet))).status).toBe(200);
    expect((await request(app).get('/api/stock-recon').set(as(vet))).status).toBe(403);
    const plan = await request(app).post('/api/vet-authorisations').set(as(vet)).send({
      productId: product, plan: 'TEST 10 ml per cow, once', conditions: 'TEST mastitis', validUntil: addDays(today, 90), vetRegistration: 'TEST-123',
    });
    expect(plan.status).toBe(201);
    expect(plan.body).toMatchObject({ productName: 'TEST Medicine', vetName: 'TEST Vet', vetRegistration: 'TEST-123', current: true });
    // The owner isn't the vet
    expect((await request(app).post('/api/vet-authorisations').set(as(owner)).send({
      productId: product, plan: 'TEST', validUntil: addDays(today, 90),
    })).status).toBe(403);
    const listed = (await request(app).get('/api/vet-authorisations').query({ productId: product }).set(as(owner))).body;
    expect(listed.map((a: any) => a.id)).toEqual([plan.body.id]);
    // The owner can withdraw it
    expect((await request(app).post(`/api/vet-authorisations/${plan.body.id}/revoke`).set(as(owner))).status).toBe(200);
    expect((await request(app).get('/api/vet-authorisations').set(as(vet))).body[0].current).toBe(false);
  });
});
