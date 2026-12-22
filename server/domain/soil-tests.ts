// Soil tests (build guide L5): lab results per paddock or block of paddocks, entered by hand or
// imported from the lab's CSV, with each result's trend over time. Results are kept as the lab
// reports them (test name, value, unit): Pulse doesn't convert units or judge the numbers.
//
// The import doesn't assume any lab's layout. The file's columns are matched by the person
// importing (which column is the paddock, the date, each test). Layouts for particular labs are
// to be added from their real files.
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { pastures, soilTests } from '@shared/schema';
import { soilTestInput } from '@shared/land';
import { csvRows, toIsoDate } from '@shared/stock';
import { LandError } from './land';
import { farmToday } from './stock';

async function farmPaddocks(farmId: string) {
  return db.select({ id: pastures.id, name: pastures.name, number: pastures.paddockNumber }).from(pastures)
    .where(and(eq(pastures.farmId, farmId), isNull(pastures.deletedAt)));
}

const resultsOf = (r: { test: string; value: number; unit?: string | null }[]) => r.map(x => ({ test: x.test, value: x.value, unit: x.unit ?? null }));

export async function listSoilTests(farmId: string) {
  const [tests, paddocks] = await Promise.all([
    db.select().from(soilTests).where(eq(soilTests.farmId, farmId)).orderBy(desc(soilTests.sampledOn), desc(soilTests.createdAt)),
    farmPaddocks(farmId),
  ]);
  const names = new Map(paddocks.map(p => [p.id, p.name]));
  return tests.map(t => ({ ...t, paddocks: t.pastureIds.map(id => names.get(id) ?? 'Paddock no longer on the farm') }));
}

async function checkPaddocks(farmId: string, ids: string[]) {
  const mine = new Set((await farmPaddocks(farmId)).map(p => p.id));
  const bad = ids.filter(id => !mine.has(id));
  if (bad.length) throw new LandError('One of those paddocks isn’t on this farm', 404);
}

export async function createSoilTest(farmId: string, userId: string, input: z.input<typeof soilTestInput>, extra: { source?: 'entered' | 'imported'; fileName?: string | null } = {}) {
  const v = soilTestInput.parse(input);
  await checkPaddocks(farmId, v.pastureIds);
  if (v.sampledOn > await farmToday(farmId)) throw new LandError('The sampling date can’t be in the future');
  const [row] = await db.insert(soilTests).values({
    farmId, pastureIds: Array.from(new Set(v.pastureIds)), sampledOn: v.sampledOn, lab: v.lab ?? null, labRef: v.labRef ?? null,
    depthMm: v.depthMm ?? null, results: resultsOf(v.results), source: extra.source ?? 'entered', fileName: extra.fileName ?? null,
    notes: v.notes ?? null, createdBy: userId,
  }).returning();
  return row;
}

export async function deleteSoilTest(farmId: string, id: string) {
  const [row] = await db.delete(soilTests).where(and(eq(soilTests.id, id), eq(soilTests.farmId, farmId))).returning({ id: soilTests.id });
  if (!row) throw new LandError('Soil test not found', 404);
}

/** Each paddock's results over time, per test (with its unit), oldest first */
export async function soilTrends(farmId: string) {
  const [tests, paddocks] = await Promise.all([listSoilTests(farmId), farmPaddocks(farmId)]);
  return paddocks.map(p => {
    const mine = tests.filter(t => t.pastureIds.includes(p.id)).sort((a, b) => a.sampledOn.localeCompare(b.sampledOn));
    const series = new Map<string, { test: string; unit: string | null; points: { sampledOn: string; value: number; testId: string }[] }>();
    for (const t of mine) {
      for (const r of t.results) {
        const key = `${r.test.toLowerCase()}|${r.unit ?? ''}`;
        const s = series.get(key) ?? { test: r.test, unit: r.unit, points: [] };
        s.points.push({ sampledOn: t.sampledOn, value: r.value, testId: t.id });
        series.set(key, s);
      }
    }
    const list = Array.from(series.values()).map(s => ({
      ...s, latest: s.points.at(-1)!, change: s.points.length > 1 ? Math.round((s.points.at(-1)!.value - s.points.at(-2)!.value) * 100) / 100 : null,
    }));
    return { pastureId: p.id, paddock: p.name, tests: mine.length, series: list };
  }).filter(p => p.tests > 0);
}

// ----- Import -----

export const importMapping = z.object({
  fileName: z.string().trim().max(255).nullable().optional(),
  text: z.string().min(1, 'The file is empty').max(5_000_000, 'That file is too big'),
  headerRow: z.number().int().min(1).max(50).default(1),
  paddockColumn: z.number().int().min(0),
  // Several paddocks in one cell (a block) are split on these
  paddockSeparator: z.string().max(3).default(';'),
  dateColumn: z.number().int().min(0).nullable().optional(),
  sampledOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(), // when the file has no date column
  labRefColumn: z.number().int().min(0).nullable().optional(),
  lab: z.string().trim().max(120).nullable().optional(),
  tests: z.array(z.object({ column: z.number().int().min(0), test: z.string().trim().min(1).max(80), unit: z.string().trim().max(30).nullable().optional() }))
    .min(1, 'Match at least one column to a test'),
});

/** The file's rows, to show its columns before they're matched */
export function previewFile(text: string) {
  const rows = csvRows(text);
  if (!rows.length) throw new LandError('No rows found in that file');
  return { rows: rows.slice(0, 12), total: rows.length };
}

const cleanName = (s: string) => s.toLowerCase().replace(/^(paddock|pdk|pad|block)\s*/i, '').replace(/[^a-z0-9]/g, '');
const numberIn = (s: string) => { const m = s.trim().match(/^(?:paddock|pdk|pad)?\s*#?\s*(\d+)$/i); return m ? Number(m[1]) : null; };

/**
 * Reads the file with the columns as matched and checks every row before saving any. A row whose
 * paddock isn't on the farm, or whose date or numbers can't be read, is listed and nothing is saved.
 */
export async function importSoilTests(farmId: string, userId: string, input: z.input<typeof importMapping>, commit: boolean) {
  const m = importMapping.parse(input);
  if (m.dateColumn == null && !m.sampledOn) throw new LandError('Say which column has the sampling date, or give the date');
  const rows = csvRows(m.text).slice(m.headerRow);
  if (!rows.length) throw new LandError('No rows under the heading');
  const paddocks = await farmPaddocks(farmId);
  const byName = new Map(paddocks.map(p => [cleanName(p.name), p]));
  const byNumber = new Map(paddocks.filter(p => p.number != null).map(p => [p.number!, p]));
  const today = await farmToday(farmId);

  const problems: { row: number; problem: string }[] = [];
  const tests: z.input<typeof soilTestInput>[] = [];
  rows.forEach((cells, i) => {
    const line = i + m.headerRow + 1;
    const cell = (c: number) => (cells[c] ?? '').trim();
    const names = cell(m.paddockColumn).split(m.paddockSeparator).map(s => s.trim()).filter(Boolean);
    if (!names.length) { problems.push({ row: line, problem: 'No paddock' }); return; }
    const ids: string[] = [];
    for (const n of names) {
      const p = byName.get(cleanName(n)) ?? (numberIn(n) != null ? byNumber.get(numberIn(n)!) : undefined);
      if (!p) { problems.push({ row: line, problem: `No paddock called “${n}” on this farm` }); return; }
      ids.push(p.id);
    }
    const sampledOn = m.dateColumn != null ? toIsoDate(cell(m.dateColumn)) : m.sampledOn!;
    if (!sampledOn) { problems.push({ row: line, problem: `Can’t read the date “${cell(m.dateColumn!)}” (use 31/12/2026 or 2026-12-31)` }); return; }
    if (sampledOn > today) { problems.push({ row: line, problem: `The date ${sampledOn} is in the future` }); return; }
    const results: { test: string; value: number; unit: string | null }[] = [];
    for (const t of m.tests) {
      const raw = cell(t.column);
      if (raw === '' || /^(-|n\/?a|nd)$/i.test(raw)) continue; // not tested
      // A "less than" result (e.g. <0.5) can't be stored as a number: list it
      const value = Number(raw.replace(/,/g, ''));
      if (!Number.isFinite(value)) { problems.push({ row: line, problem: `${t.test}: can’t read “${raw}” as a number` }); return; }
      results.push({ test: t.test, value, unit: t.unit ?? null });
    }
    if (!results.length) { problems.push({ row: line, problem: 'No results in this row' }); return; }
    tests.push({ pastureIds: ids, sampledOn, lab: m.lab ?? null, labRef: m.labRefColumn != null ? cell(m.labRefColumn) || null : null, results });
  });

  const summary = {
    rows: rows.length, ready: tests.length, problems,
    preview: tests.slice(0, 20).map(t => ({ ...t, paddocks: t.pastureIds.map(id => paddocks.find(p => p.id === id)!.name) })),
  };
  if (!commit || problems.length) return { ...summary, saved: 0 };
  // One insert, so the file is saved whole or not at all
  await db.insert(soilTests).values(tests.map(t => ({
    farmId, pastureIds: Array.from(new Set(t.pastureIds)), sampledOn: t.sampledOn, lab: t.lab ?? null, labRef: t.labRef ?? null,
    results: resultsOf(t.results), source: 'imported', fileName: m.fileName ?? null, createdBy: userId,
  })));
  return { ...summary, saved: tests.length };
}
