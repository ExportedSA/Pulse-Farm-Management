// Pulse's assistant (build guide X3), against TEST farms, with a stand-in for Claude (no API calls).
//
// Checks that the assistant stays off while Pulse has no privacy wording and until the owner has read it
// and turned it on; that a note becomes drafts whose cows, condition and medicine are looked up in the
// farm's own records, with what to check listed; that nothing is saved until a person confirms, and then
// treatments (with withholding worked out from the medicine), heats and matings are saved as the app's
// own forms save them; and that answers to questions link only to records Pulse's lookups returned.
// The 20-note accuracy check against Claude itself is scripts/x3-accuracy.ts. TEST rows are removed.
import 'dotenv/config';
import express from 'express';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { sql } from 'drizzle-orm';

const notice = vi.hoisted(() => ({ value: null as null | { version: string; text: string } }));
vi.mock('@shared/ai-notice', () => ({ get AI_NOTICE() { return notice.value; } }));

const live = !!process.env.DATABASE_URL && !!process.env.JWT_SECRET;

describe.skipIf(!live)("Pulse's assistant (X3)", { timeout: 120_000 }, () => {
  let app: express.Express;
  let systemDb: any;
  let assistant: typeof import('../../server/domain/assistant');
  const farms: string[] = [];
  const people: string[] = [];
  let owner = '', worker = '', other = '', ownerId = '';
  let farmId = '', otherFarm = '', cow501 = '', productId = '';
  const stamp = Date.now();

  const one = async (q: any) => ((await systemDb.execute(q)) as any).rows[0];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const count = async (table: string) => (await one(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE farm_id = ${farmId}`)).n;

  async function member(farm: string, role: string, name: string) {
    const { generateToken } = await import('../../server/middleware/auth');
    const email = `test-x3-${role}-${stamp}-${people.length}@example.test`;
    const id = (await one(sql`INSERT INTO users (name, email, password) VALUES (${name}, ${email}, 'x') RETURNING id`)).id;
    people.push(id);
    await systemDb.execute(sql`INSERT INTO farm_members (farm_id, user_id, role) VALUES (${farm}, ${id}, ${role})`);
    return { id, token: generateToken({ userId: id, farmId: farm, role, name } as any) };
  }

  beforeAll(async () => {
    ({ systemDb } = await import('../../server/db'));
    assistant = await import('../../server/domain/assistant');
    const { registerRoutes } = await import('../../server/routes');
    app = express();
    app.use(express.json());
    await registerRoutes(app);
    farmId = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Assistant Farm') RETURNING id`)).id;
    otherFarm = (await one(sql`INSERT INTO farms (name) VALUES ('TEST Assistant Farm B') RETURNING id`)).id;
    farms.push(farmId, otherFarm);
    ({ token: owner, id: ownerId } = await member(farmId, 'owner', 'TEST X3 Owner'));
    ({ token: worker } = await member(farmId, 'worker', 'TEST X3 Worker'));
    ({ token: other } = await member(otherFarm, 'owner', 'TEST X3 Other'));
    cow501 = (await one(sql`INSERT INTO animals (farm_id, visual_id, sex, status) VALUES (${farmId}, '501', 'female', 'active') RETURNING id`)).id;
    await systemDb.execute(sql`INSERT INTO animals (farm_id, visual_id, sex, status) VALUES (${otherFarm}, '777', 'female', 'active')`);
    productId = (await one(sql`INSERT INTO products (farm_id, name, milk_withdrawal_days, meat_withdrawal_days)
      VALUES (${farmId}, 'TEST Mastitis Tube', 4, 7) RETURNING id`)).id;
  }, 120_000);

  afterAll(async () => {
    assistant?.useAssistantModel(null);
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

  it('stays off without the privacy wording, and until the owner has read it and turned it on', async () => {
    notice.value = null;
    const status = await request(app).get('/api/assistant').set(as(worker));
    expect(status.body).toMatchObject({ available: false, enabled: false, notice: null });
    expect(status.body.reason).toMatch(/privacy wording/);
    expect((await request(app).put('/api/assistant/settings').set(as(owner)).send({ enabled: true, noticeVersion: 'x' })).status).toBe(409);
    expect((await request(app).post('/api/assistant/draft').set(as(owner)).send({ text: '2 tubes in 501' })).status).toBe(409);

    notice.value = { version: 'TEST-1', text: 'TEST wording about Claude and your records' };
    expect((await request(app).post('/api/assistant/draft').set(as(owner)).send({ text: '2 tubes in 501' })).status).toBe(409);
    expect((await request(app).put('/api/assistant/settings').set(as(worker)).send({ enabled: true, noticeVersion: 'TEST-1' })).status).toBe(403);
    expect((await request(app).put('/api/assistant/settings').set(as(owner)).send({ enabled: true })).status).toBe(400);
    const on = await request(app).put('/api/assistant/settings').set(as(owner)).send({ enabled: true, noticeVersion: 'TEST-1' });
    expect(on.body).toMatchObject({ available: true, enabled: true, acceptedVersion: 'TEST-1' });
    // A new wording turns it off until the owner reads it
    notice.value = { version: 'TEST-2', text: 'TEST new wording' };
    expect((await request(app).get('/api/assistant').set(as(owner))).body).toMatchObject({ enabled: false });
    expect((await request(app).put('/api/assistant/settings').set(as(owner)).send({ enabled: true, noticeVersion: 'TEST-2' })).body.enabled).toBe(true);
  });

  it('drafts records from a note, and saves nothing until a person confirms', async () => {
    let prompt = '';
    assistant.useAssistantModel({
      async draft(system, note) {
        prompt = system;
        expect(note).toBe('2 tubes in 501 and 999, right front. 501 on heat too. 501 AI to TEST Bull yesterday');
        return [
          { kind: 'treatment', cow_numbers: ['501', '999'], date: null, time: null, condition_code: null, product: null,
            quarters: ['RF'], dose_amount: 2, dose_unit: 'tube', bull: null, method: null, notes: null, unclear: ['The condition wasn\u2019t said.'] },
          { kind: 'heat', cow_numbers: ['501'], date: null, time: null, condition_code: null, product: null,
            quarters: [], dose_amount: null, dose_unit: null, bull: null, method: null, notes: null, unclear: [] },
          { kind: 'mating', cow_numbers: ['501'], date: '2026-01-01', time: null, condition_code: null, product: null,
            quarters: [], dose_amount: null, dose_unit: null, bull: 'TEST Bull', method: 'ai', notes: null, unclear: [] },
        ];
      },
      async turn() { throw new Error('not used'); },
    });
    const before = { t: await count('animal_treatments'), h: await count('heat_records'), b: await count('breeding_records') };
    const res = await request(app).post('/api/assistant/draft').set(as(worker))
      .send({ text: '2 tubes in 501 and 999, right front. 501 on heat too. 501 AI to TEST Bull yesterday' });
    expect(res.status).toBe(200);
    // Claude was given the farm's medicine list and MINDA conditions to choose from
    expect(prompt).toContain('TEST Mastitis Tube');
    expect(prompt).toMatch(/MC [^;]*Mastitis/i);
    const [treatment, heat, mating] = res.body.drafts;
    expect(treatment.animals).toEqual([{ cowNumber: '501', animalId: cow501 }, { cowNumber: '999', animalId: null }]);
    expect(treatment).toMatchObject({ kind: 'treatment', quarters: ['RF'], doseAmount: 2, doseUnit: 'tube', condition: null, product: null });
    expect(treatment.checks).toEqual(expect.arrayContaining([
      'The condition wasn\u2019t said.', "Cow 999 isn't in the current herd.", 'Choose the condition.',
      'Choose the medicine: without it, milk and meat withholding can\u2019t be worked out.',
    ]));
    expect(heat).toMatchObject({ kind: 'heat', animals: [{ cowNumber: '501', animalId: cow501 }] });
    expect(mating).toMatchObject({ kind: 'mating', bull: 'TEST Bull', method: 'ai', date: '2026-01-01' });
    // Nothing was saved by drafting
    expect({ t: await count('animal_treatments'), h: await count('heat_records'), b: await count('breeding_records') }).toEqual(before);

    // Not without confirming; not with a cow that isn't in the herd; not without the condition
    const fixed = { ...treatment, animals: [treatment.animals[0]] };
    expect((await request(app).post('/api/assistant/save').set(as(worker)).send({ text: 'x', drafts: [fixed] })).status).toBe(400);
    expect((await request(app).post('/api/assistant/save').set(as(worker)).send({ confirmed: true, text: 'x', drafts: [treatment] })).status).toBe(400);
    expect((await request(app).post('/api/assistant/save').set(as(worker)).send({ confirmed: true, text: 'x', drafts: [fixed] })).status).toBe(400);
    expect(await count('animal_treatments')).toBe(before.t);

    // The person chooses the condition and medicine, checks, and confirms
    const mc = await one(sql`SELECT id, code, name FROM conditions WHERE farm_id IS NULL AND code = 'MC'`);
    const confirmed = { ...fixed, condition: { id: mc.id, code: mc.code, name: mc.name }, product: { id: productId, name: 'TEST Mastitis Tube' } };
    const saved = await request(app).post('/api/assistant/save').set(as(worker))
      .send({ confirmed: true, text: res.body.text, drafts: [confirmed, heat, mating] });
    expect(saved.status).toBe(201);
    expect(saved.body.saved.map((s: any) => s.kind)).toEqual(['treatment', 'heat', 'mating']);
    const t = await one(sql`SELECT * FROM animal_treatments WHERE id = ${saved.body.saved[0].id}`);
    expect(t).toMatchObject({ animal_id: cow501, cow_id: '501', condition_id: mc.id, product_id: productId, body_part: 'Right front quarter', dose_unit: 'tube', staff_member: 'TEST X3 Worker' });
    expect(Number(t.dose_amount)).toBe(2);
    expect(t.clinical_notes).toContain('From a note: "2 tubes in 501');
    // Withholding worked out from the medicine, as the treatment form does
    expect(t.milk_clear_at).not.toBeNull();
    expect(await one(sql`SELECT detection_date::text AS d FROM heat_records WHERE id = ${saved.body.saved[1].id}`)).toBeTruthy();
    expect(await one(sql`SELECT breeding_method, straw_batch, breeding_date::text AS d FROM breeding_records WHERE id = ${saved.body.saved[2].id}`))
      .toMatchObject({ breeding_method: 'ai', straw_batch: 'TEST Bull', d: '2026-01-01' });

    // Another farm's assistant is off, and its cows aren't this farm's
    expect((await request(app).post('/api/assistant/draft').set(as(other)).send({ text: '2 tubes in 501' })).status).toBe(409);
  });

  it('answers from the records through its lookups, linking only to records they returned', async () => {
    const sent: any[] = [];
    let turn = 0;
    assistant.useAssistantModel({
      async draft() { throw new Error('not used'); },
      async turn(_system, messages) {
        sent.push(JSON.parse(JSON.stringify(messages)));
        turn++;
        if (turn === 1) {
          return { content: [{ type: 'tool_use', id: 'tu_1', name: 'find_cow', input: { cow_number: '501' } }], stop_reason: 'tool_use' } as any;
        }
        const result = JSON.parse(messages[messages.length - 1].content[0].content);
        const href = result.links[0].href;
        return { content: [{ type: 'text', text: `[Cow 501](${href}) had clinical mastitis treated today. See [this](/app/somewhere-else).` }], stop_reason: 'end_turn' } as any;
      },
    });
    const res = await request(app).post('/api/assistant/ask').set(as(worker)).send({ question: 'What happened to 501?' });
    expect(res.status).toBe(200);
    const href = `/app/animals/${cow501}/timeline`;
    expect(res.body.answer).toBe(`[Cow 501](${href}) had clinical mastitis treated today. See this.`);
    expect(res.body.links).toEqual([{ label: 'Cow 501', href }]);
    // The lookup ran under this farm: it found her treatment and medicine
    const toolResult = JSON.parse(sent[1][2].content[0].content).result;
    expect(toolResult.found).toBe(true);
    expect(toolResult.treatments[0]).toMatchObject({ medicine: 'TEST Mastitis Tube' });
    expect(toolResult.milk_withheld_now).toBe(true);
  });
});
