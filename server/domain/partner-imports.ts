// Partner export files (build guide R3, R4): herd tests, matings and calvings from a MINDA export,
// and daily milk supply from a Farm Source download. The import screen matches the file's columns
// to these fields and sends the rows as { field: value }; this checks every row, says which can't
// be brought in and why, and saves the rest. Loading the same file twice adds nothing twice.
import { sql } from 'drizzle-orm';
import { db } from '../db';
import { breedingRecords, calvingRecords, herdTestResults } from '@shared/schema';
import { MapError, rowsOf } from './farm-map';
import {
  importKind, parseDate, parseNumber,
  type ImportKind, type ImportReport, type ImportRowResult,
} from '@shared/partner-imports';

export const MAX_IMPORT_ROWS = 20000;
type Row = Record<string, unknown>;

const text = (v: unknown) => (v == null ? '' : String(v).trim());
/** Cow numbers as written in different files: "0123", "123 ", "123" are the same cow */
const animalKey = (v: unknown) => {
  const s = text(v).toLowerCase();
  return /^\d+$/.test(s) ? String(Number(s)) : s;
};

async function animalIndex(farmId: string) {
  const rows = rowsOf(await db.execute(sql`
    SELECT id, visual_id, cow_id, lifetime_id, eid, name FROM animals WHERE farm_id = ${farmId} AND deleted_at IS NULL`)) as any[];
  const byKey = new Map<string, Set<string>>();
  for (const r of rows) {
    for (const v of [r.visual_id, r.cow_id, r.lifetime_id, r.eid, r.name]) {
      const k = animalKey(v);
      if (!k) continue;
      if (!byKey.has(k)) byKey.set(k, new Set());
      byKey.get(k)!.add(r.id);
    }
  }
  return (v: unknown): { id?: string; problem?: string } => {
    const k = animalKey(v);
    if (!k) return { problem: 'no cow given' };
    const ids = byKey.get(k);
    if (!ids) return { problem: `cow ${text(v)} isn't in Pulse` };
    if (ids.size > 1) return { problem: `more than one animal in Pulse matches ${text(v)}` };
    return { id: Array.from(ids)[0] };
  };
}

function numbers(row: Row, keys: string[], problems: string[]) {
  const out: Record<string, number | null> = {};
  for (const k of keys) {
    const raw = row[k];
    const n = parseNumber(raw);
    if (n === null && text(raw) !== '') problems.push(`${k} "${text(raw)}" isn't a number`);
    out[k] = n;
  }
  return out;
}

const str = (n: number | null) => (n === null ? null : String(n));

function matingMethod(v: unknown): 'ai' | 'natural' | 'et' | null | undefined {
  const s = text(v).toLowerCase();
  if (!s || /\b(ai|a\.i\.|artificial|insem)/.test(s)) return 'ai';
  if (/(bull|natural|\bnm\b|nat\b|run)/.test(s)) return 'natural';
  if (/(\bet\b|embryo)/.test(s)) return 'et';
  return undefined;
}

function pregnancy(v: unknown): 'pregnant' | 'not_pregnant' | 'unknown' | null {
  const s = text(v).toLowerCase();
  if (!s) return null;
  if (/^(p|y|yes|pregnant|in calf|incalf|pd\+|positive|\+)$/.test(s) || /pregnant/.test(s) && !/not/.test(s)) return 'pregnant';
  if (/^(e|n|no|empty|not pregnant|pd-|negative|-)$/.test(s) || /empty|not pregnant/.test(s)) return 'not_pregnant';
  return 'unknown';
}

function calfSex(v: unknown): 'heifer' | 'bull' | null | undefined {
  const s = text(v).toLowerCase();
  if (!s) return null;
  if (/^(f|h|heifer|female)$/.test(s)) return 'heifer';
  if (/^(m|b|bull|male)$/.test(s)) return 'bull';
  return undefined;
}

/**
 * Check (and unless dryRun, save) the rows. Rows already in Pulse are counted as skipped; Farm
 * Source days already brought in are replaced with the file's figures.
 */
export async function runImport(
  farmId: string, userId: string, kind: ImportKind, rows: Row[], dryRun: boolean,
): Promise<ImportReport> {
  const def = importKind(kind);
  if (!def) throw new MapError('Unknown import');
  if (!Array.isArray(rows) || rows.length === 0) throw new MapError('The file has no rows');
  if (rows.length > MAX_IMPORT_ROWS) throw new MapError(`At most ${MAX_IMPORT_ROWS.toLocaleString()} rows at a time`);

  const results: ImportRowResult[] = [];
  const bad = (row: number, problems: string[], animal?: string) => results.push({ row, ok: false, problems, animal: animal ?? null });
  let skipped = 0;
  let saved = 0;

  if (kind === 'farm-source-milk') {
    // Several rows for one day (e.g. two collections) are added together
    const days = new Map<string, { litres: number; ms: number | null; fatKg: number | null; proteinKg: number | null; fatPctL: number; proteinPctL: number; pctLitres: number; sccL: number; sccLitres: number; grades: Set<string>; temp: number | null }>();
    rows.forEach((row, i) => {
      const problems: string[] = [];
      const date = parseDate(row.date);
      if (!date) problems.push(text(row.date) ? `date "${text(row.date)}" isn't a date` : 'no date');
      const n = numbers(row, ['litres', 'milkSolidsKg', 'fatKg', 'fatPercent', 'proteinKg', 'proteinPercent', 'scc', 'temperature'], problems);
      if (n.litres === null) problems.push('no volume');
      else if (n.litres < 0) problems.push('volume below zero');
      if (problems.length) return bad(i + 2, problems);
      const d = days.get(date!) ?? { litres: 0, ms: null, fatKg: null, proteinKg: null, fatPctL: 0, proteinPctL: 0, pctLitres: 0, sccL: 0, sccLitres: 0, grades: new Set<string>(), temp: null };
      const add = (a: number | null, b: number | null) => (b === null ? a : (a ?? 0) + b);
      d.litres += n.litres!;
      d.ms = add(d.ms, n.milkSolidsKg); d.fatKg = add(d.fatKg, n.fatKg); d.proteinKg = add(d.proteinKg, n.proteinKg);
      if (n.fatPercent !== null && n.proteinPercent !== null) { d.fatPctL += n.fatPercent * n.litres!; d.proteinPctL += n.proteinPercent * n.litres!; d.pctLitres += n.litres!; }
      if (n.scc !== null) { d.sccL += n.scc * n.litres!; d.sccLitres += n.litres!; }
      if (text(row.grade)) d.grades.add(text(row.grade));
      if (n.temperature !== null) d.temp = n.temperature;
      days.set(date!, d);
    });
    const existing = new Set((rowsOf(await db.execute(sql`
      SELECT date::text AS day FROM milk_records WHERE farm_id = ${farmId} AND source = 'farm-source'`)) as any[]).map(r => r.day));
    skipped = Array.from(days.keys()).filter(d => existing.has(d)).length; // replaced, not added again
    if (!dryRun && days.size) {
      await db.transaction(async tx => {
        for (const [date, d] of Array.from(days.entries())) {
          await tx.execute(sql`
            INSERT INTO milk_records (farm_id, date, total_volume, milk_solids_kg, fat_kg, protein_kg, average_fat, average_protein,
                                      average_somatic_cell_count, grade, temperature, milking_time, source, created_by)
            VALUES (${farmId}, ${date}::date, ${d.litres}, ${str(d.ms)}, ${str(d.fatKg)}, ${str(d.proteinKg)},
                    ${d.pctLitres ? (d.fatPctL / d.pctLitres).toFixed(2) : null}, ${d.pctLitres ? (d.proteinPctL / d.pctLitres).toFixed(2) : null},
                    ${d.sccLitres ? Math.round((d.sccL / d.sccLitres) * 1000) : null}, ${d.grades.size ? Array.from(d.grades).join('; ').slice(0, 100) : null},
                    ${str(d.temp)}, 'combined', 'farm-source', ${userId})
            ON CONFLICT (farm_id, source, date) WHERE source IS NOT NULL DO UPDATE SET
              total_volume = EXCLUDED.total_volume, milk_solids_kg = EXCLUDED.milk_solids_kg, fat_kg = EXCLUDED.fat_kg,
              protein_kg = EXCLUDED.protein_kg, average_fat = EXCLUDED.average_fat, average_protein = EXCLUDED.average_protein,
              average_somatic_cell_count = EXCLUDED.average_somatic_cell_count, grade = EXCLUDED.grade,
              temperature = EXCLUDED.temperature, updated_at = now()`);
          saved++;
        }
      });
    }
    return report(kind, rows.length, days.size, skipped, results, dryRun ? undefined : saved);
  }

  // MINDA: one record per cow per date
  const findAnimal = await animalIndex(farmId);
  const existingSql = kind === 'minda-herd-tests'
    ? sql`SELECT animal_id AS a, test_date::text AS d FROM herd_test_results WHERE farm_id = ${farmId}`
    : kind === 'minda-matings'
      ? sql`SELECT animal_id AS a, breeding_date::text AS d FROM breeding_records WHERE farm_id = ${farmId}`
      : sql`SELECT dam_id AS a, calving_date::text AS d FROM calving_records WHERE farm_id = ${farmId}`;
  const existing = new Set((rowsOf(await db.execute(existingSql)) as any[]).map(r => `${r.a}|${r.d}`));
  const dateKey = { 'minda-herd-tests': 'testDate', 'minda-matings': 'matingDate', 'minda-calvings': 'calvingDate' }[kind];
  const toSave: any[] = [];

  rows.forEach((row, i) => {
    const problems: string[] = [];
    const animal = findAnimal(row.animal);
    if (animal.problem) problems.push(animal.problem);
    const date = parseDate(row[dateKey]);
    if (!date) problems.push(text(row[dateKey]) ? `date "${text(row[dateKey])}" isn't a date` : 'no date');
    let values: any = null;
    if (kind === 'minda-herd-tests') {
      const n = numbers(row, ['milkLitres', 'fatPercent', 'fatKg', 'proteinPercent', 'proteinKg', 'milkSolidsKg', 'scc', 'daysInMilk', 'lactationNumber'], problems);
      values = {
        milkTotalLitres: str(n.milkLitres), fatPercent: str(n.fatPercent), fatKg: str(n.fatKg), proteinPercent: str(n.proteinPercent),
        proteinKg: str(n.proteinKg), milkSolidsKg: str(n.milkSolidsKg), scc: n.scc === null ? null : Math.round(n.scc),
        assessment: text(row.assessment).slice(0, 50) || null, abnormalCode: text(row.abnormalCode).slice(0, 20) || null,
        daysInMilk: n.daysInMilk === null ? null : Math.round(n.daysInMilk), lactationNumber: n.lactationNumber === null ? null : Math.round(n.lactationNumber),
      };
    } else if (kind === 'minda-matings') {
      const method = matingMethod(row.matingType);
      if (method === undefined) problems.push(`mating type "${text(row.matingType)}" isn't AI, bull or embryo transfer`);
      const heat = text(row.heatDate) ? parseDate(row.heatDate) : null;
      if (text(row.heatDate) && !heat) problems.push(`heat date "${text(row.heatDate)}" isn't a date`);
      const due = text(row.dueDate) ? parseDate(row.dueDate) : null;
      if (text(row.dueDate) && !due) problems.push(`expected calving "${text(row.dueDate)}" isn't a date`);
      const pd = pregnancy(row.pregnancy);
      values = {
        breedingMethod: method, heatDetectedDate: heat, expectedCalvingDate: due, pregnancyResult: pd,
        conceptionConfirmed: pd === 'pregnant', notes: text(row.sire) ? `Sire: ${text(row.sire)}` : null,
      };
    } else {
      const sex = calfSex(row.calfSex);
      if (sex === undefined) problems.push(`calf sex "${text(row.calfSex)}" isn't heifer or bull`);
      const assistance = text(row.assistance);
      const fate = text(row.calfFate);
      const notes = [text(row.calfId) && `Calf ID: ${text(row.calfId)}`, text(row.comments)].filter(Boolean).join('. ');
      values = {
        calfSex: sex ?? null, assistanceType: assistance.slice(0, 100) || null,
        assistanceRequired: !!assistance && !/^(none|nil|no|0|unassisted|n)$/i.test(assistance),
        calfHealthStatus: fate.slice(0, 100) || null, stillborn: /(dead|still|died|born dead)/i.test(fate), notes: notes || null,
      };
    }
    if (problems.length) return bad(i + 2, problems, text(row.animal));
    const key = `${animal.id}|${date}`;
    if (existing.has(key)) { skipped++; return; }
    existing.add(key); // a second row for the same cow and day in this file is skipped too
    toSave.push({ animalId: animal.id!, date: date!, values });
  });

  if (!dryRun && toSave.length) {
    await db.transaction(async tx => {
      for (let i = 0; i < toSave.length; i += 500) {
        const chunk = toSave.slice(i, i + 500);
        if (kind === 'minda-herd-tests') {
          await tx.insert(herdTestResults).values(chunk.map(r => ({ farmId, animalId: r.animalId, testDate: r.date, ...r.values, source: 'minda' })));
        } else if (kind === 'minda-matings') {
          await tx.insert(breedingRecords).values(chunk.map(r => ({
            farmId, animalId: r.animalId, breedingDate: r.date, recordedBy: userId, source: 'minda', ...r.values,
          })));
        } else {
          await tx.insert(calvingRecords).values(chunk.map(r => ({ farmId, damId: r.animalId, calvingDate: r.date, recordedBy: userId, source: 'minda', ...r.values })));
        }
        saved += chunk.length;
      }
    });
  }
  return report(kind, rows.length, toSave.length, skipped, results, dryRun ? undefined : saved);
}

function report(kind: ImportKind, rows: number, ready: number, skipped: number, results: ImportRowResult[], saved?: number): ImportReport {
  return { kind, rows, ready, skipped, problems: results.slice(0, 50), problemCount: results.length, ...(saved === undefined ? {} : { saved }) };
}
