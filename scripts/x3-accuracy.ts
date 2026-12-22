// X3 accuracy check: 20 TEST notes, written for this check, run through the same drafting call and
// prompt Pulse uses (server/domain/assistant.ts), against Claude. Each draft is compared field by
// field with what the note says. Uses the MINDA condition list from the database and a TEST medicine
// list; no farm's records are sent. Costs a few cents of API use.
//   npx tsx scripts/x3-accuracy.ts [results.md]
// Needs Claude credentials: `ant auth login` (or ANTHROPIC_API_KEY).
import 'dotenv/config';
import fs from 'fs';

const TODAY = '2026-12-21'; // a Monday
const PRODUCTS = ['TEST Tube A', 'TEST Lame Spray', 'TEST Calcium Bag', 'TEST Dry Cow', 'TEST Penicillin Inj', 'TEST Eye Powder'];

type Expect = {
  kind: 'treatment' | 'heat' | 'mating' | 'unclear';
  cows?: string[]; date?: string; time?: string; condition?: string | null; product?: string | null;
  quarters?: string[]; dose?: number; unit?: string; method?: 'ai' | 'natural'; bull?: string;
};

const NOTES: [string, Expect][] = [
  ['2 tubes in 432, right front', { kind: 'treatment', cows: ['432'], quarters: ['RF'], dose: 2, condition: null, product: null }],
  ['Gave 503 a TEST Tube A in the left back quarter for clinical mastitis', { kind: 'treatment', cows: ['503'], quarters: ['LH'], condition: 'MC', product: 'TEST Tube A', dose: 1 }],
  ['118 is on heat', { kind: 'heat', cows: ['118'], date: TODAY }],
  ["AI'd 214 and 215 to TEST Bull Kingpin this morning", { kind: 'mating', cows: ['214', '215'], method: 'ai', bull: 'TEST Bull Kingpin', date: TODAY }],
  ['Cow 67 lame back left, white line, sprayed with TEST Lame Spray', { kind: 'treatment', cows: ['67'], condition: 'WL', product: 'TEST Lame Spray', quarters: [] }],
  ['Black mastitis in 290 left front, 3 tubes TEST Tube A', { kind: 'treatment', cows: ['290'], condition: 'MK', quarters: ['LF'], product: 'TEST Tube A', dose: 3 }],
  ['Saw 77, 78 and 1203 bulling yesterday', { kind: 'heat', cows: ['77', '78', '1203'], date: '2026-12-20' }],
  ['Milk fever in 5, gave her TEST Calcium Bag at 6:30', { kind: 'treatment', cows: ['5'], condition: 'MF', product: 'TEST Calcium Bag', time: '06:30' }],
  ['Bull got 341 on Saturday', { kind: 'mating', cows: ['341'], method: 'natural', date: '2026-12-19' }],
  ['Need to order more meal', { kind: 'unclear' }],
  ['Two tubes TEST Tube A in 412 RF and LH', { kind: 'treatment', cows: ['412'], quarters: ['RF', 'LH'], product: 'TEST Tube A', dose: 2 }],
  ['609 dried off with TEST Dry Cow all four quarters', { kind: 'treatment', cows: ['609'], condition: 'DO', product: 'TEST Dry Cow', quarters: ['LF', 'RF', 'LH', 'RH'] }],
  ['Heat in 88', { kind: 'heat', cows: ['88'] }],
  ['Footrot in 140, 10 ml TEST Penicillin Inj', { kind: 'treatment', cows: ['140'], condition: 'FR', product: 'TEST Penicillin Inj', dose: 10, unit: 'ml' }],
  ['Calf 2205 scouring, gave electrolytes', { kind: 'treatment', cows: ['2205'], condition: 'DI', product: null }],
  ['Inseminated 33 with TEST Straw Jersey 7 at 4pm', { kind: 'mating', cows: ['33'], method: 'ai', bull: 'TEST Straw Jersey 7', time: '16:00' }],
  ['Retained membranes 451, TEST Penicillin Inj 20 ml', { kind: 'treatment', cows: ['451'], condition: 'RM', product: 'TEST Penicillin Inj', dose: 20, unit: 'ml' }],
  ['Cow 300 and cow 301 both on heat this arvo', { kind: 'heat', cows: ['300', '301'], date: TODAY }],
  ['Gave 222 a tube right hind, sub clinical from the herd test', { kind: 'treatment', cows: ['222'], condition: 'MB', quarters: ['RH'], dose: 1, product: null }],
  ['Pink eye in 15, TEST Eye Powder', { kind: 'treatment', cows: ['15'], condition: 'PE', product: 'TEST Eye Powder' }],
];

const same = (a: string[] = [], b: string[] = []) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

(async () => {
  const { sql } = await import('drizzle-orm');
  const { systemDb } = await import('../server/db');
  const { claudeModel, draftSystemPrompt } = await import('../server/domain/assistant');
  const conditions = ((await systemDb.execute(sql`SELECT code, name FROM conditions WHERE farm_id IS NULL AND code IS NOT NULL ORDER BY category, code`)) as any).rows;
  const system = draftSystemPrompt(TODAY, conditions, PRODUCTS.map(name => ({ name })));

  let fields = 0, right = 0, notesRight = 0;
  const rows: string[] = [];
  for (const [i, [note, want]] of NOTES.entries()) {
    const got = await claudeModel.draft(system, note);
    const misses: string[] = [];
    const check = (name: string, ok: boolean) => { fields++; if (ok) right++; else misses.push(name); };
    const records = got.filter(r => r.kind !== 'unclear' || want.kind === 'unclear');
    if (want.kind === 'unclear') {
      check('kind', got.every(r => r.kind === 'unclear'));
    } else {
      const r = records.find(x => x.kind === want.kind);
      check('kind', !!r && records.length === 1);
      if (r) {
        if (want.cows) check('cows', same(r.cow_numbers.map(c => c.trim()), want.cows));
        if (want.date) check('date', (r.date ?? TODAY) === want.date);
        if (want.time) check('time', r.time === want.time);
        if (want.condition !== undefined) check('condition', norm(r.condition_code) === norm(want.condition));
        if (want.product !== undefined) check('product', norm(r.product) === norm(want.product));
        if (want.quarters) check('quarters', same(r.quarters, want.quarters));
        if (want.dose !== undefined) check('dose', r.dose_amount === want.dose);
        if (want.unit) check('unit', norm(r.dose_unit).replace(/s$/, '') === want.unit);
        if (want.method) check('method', r.method === want.method);
        if (want.bull) check('bull', norm(r.bull) === norm(want.bull));
      } else {
        misses.push(`(got ${got.map(x => x.kind).join(', ') || 'nothing'})`);
      }
    }
    if (!misses.length) notesRight++;
    rows.push(`| ${i + 1} | ${note} | ${misses.length ? `wrong: ${misses.join(', ')}` : 'all right'} | ${JSON.stringify(got).replace(/\|/g, '/')} |`);
    console.log(`${i + 1}. ${misses.length ? 'WRONG ' + misses.join(', ') : 'ok'}  ${note}`);
  }
  const summary = `${notesRight} of ${NOTES.length} notes fully right; ${right} of ${fields} fields right (${Math.round((right / fields) * 100)}%).`;
  console.log(summary);
  const out = process.argv[2];
  if (out) {
    fs.writeFileSync(out, [
      '# X3 accuracy: 20 TEST notes', '',
      `Run ${new Date().toISOString()} with claude-opus-5-5, the prompt and output format Pulse uses, the MINDA condition list and a TEST medicine list. Today was taken as ${TODAY}.`, '',
      `**${summary}**`, '',
      '| # | Note | Result | Draft from Claude |', '|---|---|---|---|', ...rows, '',
    ].join('\n'));
  }
  process.exit(0);
})().catch(e => { console.error(e?.message ?? e); process.exit(1); });
