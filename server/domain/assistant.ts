// Pulse's assistant (build guide X3), built on Claude through Anthropic's API.
//
//  - draftRecords: a note ("2 tubes in 432, right front") becomes draft records. Claude returns only
//    what the note said (structured output); cows, conditions and medicines are then looked up in the
//    farm's own records. Nothing is written: a person checks each draft and confirms it (saveDrafts).
//  - ask: a question is answered from the farm's records through read-only tools that run here, under
//    the farm's row-level security; the answer links only to records those tools returned.
//
// Off for every farm until the business has added its privacy wording (shared/ai-notice.ts) and the
// farm's owner has read it and turned the assistant on.
import Anthropic from '@anthropic-ai/sdk';
import { betaJSONSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/beta/json-schema';
import { sql } from 'drizzle-orm';
import { db } from '../db';
import { MapError, rowsOf } from './farm-map';
import { farmToday } from './stock';
import { storage } from '../storage';
import logger from '../config/logger';
import { AI_NOTICE } from '@shared/ai-notice';
import {
  QUARTER_NAMES, draftResponseSchema,
  type AskResult, type AssistantStatus, type DraftRecordRaw, type DraftResult, type RecordDraft, type SaveResult,
} from '@shared/assistant';

const MODEL = 'claude-opus-5-5';
// If Claude declines, the API re-runs the request on its fallback model in the same call
const FALLBACK = { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const };
const MAX_NOTE = 2000;
const MAX_QUESTION = 500;
const MAX_TURNS = 6;

// ── Claude ──

/** The calls the assistant makes to Claude. Tests swap in their own. */
export interface AssistantModel {
  draft(system: string, note: string): Promise<DraftRecordRaw[]>;
  turn(system: string, messages: Anthropic.Beta.BetaMessageParam[], tools: Anthropic.Beta.BetaTool[]): Promise<Anthropic.Beta.BetaMessage>;
}

let client: Anthropic | null = null;
const claude = () => (client ??= new Anthropic());

// JSON schema for the draft (strict: every field required, nothing extra)
const nullable = (type: string) => ({ type: [type, 'null'] });
const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    records: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['treatment', 'heat', 'mating', 'unclear'] },
          cow_numbers: { type: 'array', items: { type: 'string' } },
          date: nullable('string'),
          time: nullable('string'),
          condition_code: nullable('string'),
          product: nullable('string'),
          quarters: { type: 'array', items: { type: 'string', enum: ['LF', 'RF', 'LH', 'RH'] } },
          dose_amount: nullable('number'),
          dose_unit: nullable('string'),
          bull: nullable('string'),
          method: { type: ['string', 'null'], enum: ['ai', 'natural', null] },
          notes: nullable('string'),
          unclear: { type: 'array', items: { type: 'string' } },
        },
        required: ['kind', 'cow_numbers', 'date', 'time', 'condition_code', 'product', 'quarters', 'dose_amount',
          'dose_unit', 'bull', 'method', 'notes', 'unclear'],
        additionalProperties: false,
      },
    },
  },
  required: ['records'],
  additionalProperties: false,
} as const;

class RefusedError extends Error {}

export const claudeModel: AssistantModel = {
  async draft(system, note) {
    const response = await claude().beta.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      ...FALLBACK,
      output_config: { effort: 'medium', format: betaJSONSchemaOutputFormat(DRAFT_SCHEMA as any) },
      system,
      messages: [{ role: 'user', content: note }],
    });
    if (response.stop_reason === 'refusal') throw new RefusedError('Claude declined this note');
    return draftResponseSchema.parse(response.parsed_output).records;
  },
  async turn(system, messages, tools) {
    const response = await claude().beta.messages.create({
      model: MODEL,
      max_tokens: 4000,
      ...FALLBACK,
      output_config: { effort: 'medium' },
      system,
      tools,
      messages,
    });
    if (response.stop_reason === 'refusal') throw new RefusedError('Claude declined this question');
    return response;
  },
};

let model: AssistantModel = claudeModel;
/** Tests only */
export function useAssistantModel(m: AssistantModel | null) { model = m ?? claudeModel; }

// ── On or off ──

async function farmSettings(farmId: string) {
  const [f] = rowsOf(await db.execute(sql`SELECT name, settings->'aiAssistant' AS ai FROM farms WHERE id = ${farmId}`)) as any[];
  if (!f) throw new MapError('Farm not found', 404);
  return { name: f.name as string, ai: (f.ai ?? {}) as { enabled?: boolean; version?: string } };
}

export async function assistantStatus(farmId: string): Promise<AssistantStatus> {
  const { ai } = await farmSettings(farmId);
  const enabled = !!AI_NOTICE && ai.enabled === true && ai.version === AI_NOTICE.version;
  return {
    available: !!AI_NOTICE,
    enabled,
    reason: !AI_NOTICE
      ? "The assistant can't be turned on until the privacy wording for it has been added to Pulse."
      : enabled ? null
        : ai.enabled && ai.version !== AI_NOTICE.version ? 'The privacy wording has changed. The owner needs to read it and turn the assistant on again.'
          : "The farm's owner hasn't turned the assistant on.",
    notice: AI_NOTICE,
    acceptedVersion: ai.version ?? null,
  };
}

export async function setAssistantEnabled(farmId: string, userId: string, input: { enabled?: unknown; noticeVersion?: unknown }) {
  if (typeof input.enabled !== 'boolean') throw new MapError('Say whether to turn the assistant on', 400);
  if (input.enabled) {
    if (!AI_NOTICE) throw new MapError("The assistant can't be turned on until the privacy wording for it has been added to Pulse", 409);
    if (input.noticeVersion !== AI_NOTICE.version) throw new MapError('Read the current privacy wording first', 400);
  }
  const value = input.enabled
    ? { enabled: true, version: AI_NOTICE!.version, by: userId, at: new Date().toISOString() }
    : { enabled: false, by: userId, at: new Date().toISOString() };
  await db.execute(sql`UPDATE farms SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{aiAssistant}', ${JSON.stringify(value)}::jsonb), updated_at = now() WHERE id = ${farmId}`);
  return assistantStatus(farmId);
}

async function requireOn(farmId: string) {
  const status = await assistantStatus(farmId);
  if (!status.enabled) throw new MapError(status.reason ?? 'The assistant is off', 409);
}

function apiProblem(error: unknown): never {
  if (error instanceof MapError) throw error;
  if (error instanceof RefusedError) throw new MapError("Pulse's assistant can't help with that one.", 422);
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    throw new MapError("Claude isn't set up on this server", 503);
  }
  if (error instanceof Anthropic.RateLimitError) throw new MapError('The assistant is busy. Try again in a minute.', 503);
  if (error instanceof Anthropic.APIError) {
    logger.error({ err: error, status: error.status }, 'Claude API error');
    throw new MapError("The assistant couldn't be reached. Try again.", 502);
  }
  if (error instanceof Error && /api key|apiKey|authToken|credential/i.test(error.message)) {
    throw new MapError("Claude isn't set up on this server", 503);
  }
  throw error;
}

// ── Notes to draft records ──

async function farmLists(farmId: string) {
  const conditions = rowsOf(await db.execute(sql`
    SELECT id, code, name, category FROM conditions WHERE (farm_id IS NULL OR farm_id = ${farmId}) AND code IS NOT NULL ORDER BY category, code`)) as any[];
  const products = rowsOf(await db.execute(sql`
    SELECT id, name FROM products WHERE farm_id = ${farmId} AND deleted_at IS NULL ORDER BY name`)) as any[];
  return { conditions, products };
}

export function draftSystemPrompt(today: string, conditions: { code: string; name: string }[], products: { name: string }[]) {
  return [
    'You turn a dairy farmer\u2019s short voice or chat note into draft farm records for Pulse, a New Zealand farm app.',
    'A person checks every draft before anything is saved, so record only what the note says. Never guess a cow, a',
    'condition, a medicine, a dose or a date that wasn\u2019t said: leave it null (or empty) and say in "unclear" what is missing.',
    '',
    'Kinds: "treatment" (a medicine or tubes given, or a cow treated for a condition), "heat" (a cow seen on heat or',
    'cycling), "mating" (a cow mated: AI or a bull), "unclear" (anything else). One record per kind of event; a record',
    'can list several cows when the same thing happened to each. Cow numbers are the numbers said, as written digits.',
    'Quarters: LF left front, RF right front, LH left hind (back), RH right hind (back).',
    'For tubes or doses given now, put the count in dose_amount and the unit (e.g. "tube", "ml") in dose_unit.',
    `condition_code: a code from this list only, and only when the note names or clearly describes that condition: ${conditions.map(c => `${c.code} ${c.name}`).join('; ')}.`,
    `product: the medicine exactly as written in this list, only when the note names it: ${products.length ? products.map(p => p.name).join('; ') : '(the farm has no medicines listed)'}.`,
    `Dates: today is ${today} (New Zealand). "Yesterday", weekdays and similar become YYYY-MM-DD; no date said means null`,
    '(today). Times as HH:MM, 24-hour, only when said ("this morning" is not a time).',
    'bull: the bull or straw named for a mating. method: "ai" for AI or a straw, "natural" for a bull run with the cows.',
    'notes: anything else in the note worth keeping on the record, in plain words; otherwise null.',
  ].join('\n');
}

export async function draftRecords(farmId: string, text: unknown): Promise<DraftResult> {
  await requireOn(farmId);
  if (typeof text !== 'string' || !text.trim()) throw new MapError('Say or type a note first', 400);
  const note = text.trim().slice(0, MAX_NOTE);
  const today = await farmToday(farmId);
  const { conditions, products } = await farmLists(farmId);
  let raw: DraftRecordRaw[];
  try {
    raw = await model.draft(draftSystemPrompt(today, conditions, products), note);
  } catch (e) { apiProblem(e); }

  const drafts: RecordDraft[] = [];
  for (const r of raw!) {
    const checks = [...r.unclear];
    const animals: RecordDraft['animals'] = [];
    for (const n of r.cow_numbers.map(x => x.trim()).filter(Boolean)) {
      const found = rowsOf(await db.execute(sql`
        SELECT id FROM animals WHERE farm_id = ${farmId} AND status = 'active' AND deleted_at IS NULL
          AND (visual_id = ${n} OR cow_id = ${n}) LIMIT 2`)) as any[];
      animals.push({ cowNumber: n, animalId: found.length === 1 ? found[0].id : null });
      if (found.length !== 1) checks.push(found.length ? `More than one current animal is numbered ${n}.` : `Cow ${n} isn't in the current herd.`);
    }
    if (!animals.length && r.kind !== 'unclear') checks.push('No cow number was said.');
    const condition = r.condition_code ? conditions.find(c => c.code.toLowerCase() === r.condition_code!.toLowerCase()) : null;
    if (r.condition_code && !condition) checks.push(`"${r.condition_code}" isn't on the condition list.`);
    const product = r.product ? products.find(p => p.name.toLowerCase() === r.product!.toLowerCase().trim()) : null;
    if (r.product && !product) checks.push(`"${r.product}" isn't on the farm's medicine list.`);
    if (r.kind === 'treatment') {
      if (!condition) checks.push('Choose the condition.');
      if (!product) checks.push('Choose the medicine: without it, milk and meat withholding can\u2019t be worked out.');
    }
    const date = r.date && /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : today;
    if (date > today) checks.push('The date is in the future.');
    drafts.push({
      kind: r.kind, animals, date, time: r.time && /^\d{2}:\d{2}$/.test(r.time) ? r.time : null,
      condition: condition ? { id: condition.id, code: condition.code, name: condition.name } : null,
      product: product ? { id: product.id, name: product.name } : null,
      quarters: r.quarters, doseAmount: r.dose_amount, doseUnit: r.dose_unit, bull: r.bull, method: r.method,
      notes: r.notes, checks: Array.from(new Set(checks)),
    });
  }
  return { text: note, drafts };
}

/**
 * Saves drafts a person has checked (and perhaps corrected) and confirmed. Each cow in a draft gets
 * its own record, made the same way as the app's own forms.
 */
export async function saveDrafts(farmId: string, user: { id: string; name: string }, input: { confirmed?: unknown; text?: unknown; drafts?: unknown }): Promise<SaveResult> {
  await requireOn(farmId);
  if (input.confirmed !== true) throw new MapError('Check the drafts and confirm them first', 400);
  if (!Array.isArray(input.drafts) || !input.drafts.length) throw new MapError('Nothing to save', 400);
  const drafts = input.drafts as RecordDraft[];
  const note = typeof input.text === 'string' ? input.text.slice(0, MAX_NOTE) : '';
  const today = await farmToday(farmId);
  // Everything is checked before anything is saved
  for (const d of drafts) {
    if (!['treatment', 'heat', 'mating'].includes(d.kind)) throw new MapError('Only treatments, heats and matings can be saved from a note', 400);
    if (!Array.isArray(d.animals) || !d.animals.length || d.animals.some(a => !a.animalId)) throw new MapError('Every draft needs cows from the current herd', 400);
    if (typeof d.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d.date) || d.date > today) throw new MapError('Every draft needs a date, not in the future', 400);
    if (d.kind === 'treatment' && !d.condition?.id) throw new MapError('Choose the condition for each treatment', 400);
  }
  const noteLine = note ? `From a note: "${note}"` : null;
  const saved: SaveResult['saved'] = [];
  const now = new Intl.DateTimeFormat('en-NZ', { timeZone: 'Pacific/Auckland', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
  for (const d of drafts) {
    for (const a of d.animals) {
      const notes = [d.notes, noteLine].filter(Boolean).join('\n') || null;
      if (d.kind === 'treatment') {
        // The note says what was given, so the dose is recorded as given then: withholding runs from it
        const when = `${d.date}T${d.time ?? (d.date === today ? now : '12:00')}`;
        const t = await storage.createAnimalTreatment({
          animalId: a.animalId!, cowId: a.cowNumber, staffMemberId: user.id, staffMember: user.name,
          dateTime: when, dosesGiven: 1, totalDoses: 1, lastDoseAt: when,
          conditionId: d.condition!.id, condition: d.condition!.name,
          bodyPart: d.quarters?.length ? d.quarters.map(q => `${QUARTER_NAMES[q]} quarter`).join(', ') : null,
          productId: d.product?.id ?? null,
          doseAmount: d.doseAmount == null ? null : String(d.doseAmount), doseUnit: d.doseUnit ?? null,
          clinicalNotes: notes, status: 'active',
        } as any);
        saved.push({ kind: 'treatment', id: t.id, cowNumber: a.cowNumber });
      } else if (d.kind === 'heat') {
        const h = await storage.createHeatRecord({
          animalId: a.animalId!, detectionDate: d.date, detectionTime: d.time, detectionMethod: 'visual', detectedBy: user.id, notes,
        } as any);
        saved.push({ kind: 'heat', id: h.id, cowNumber: a.cowNumber });
      } else {
        const b = await storage.createBreedingRecord({
          animalId: a.animalId!, breedingDate: d.date, breedingMethod: d.method ?? 'ai', recordedBy: user.id,
          strawBatch: d.bull ?? null, notes,
        } as any);
        saved.push({ kind: 'mating', id: b.id, cowNumber: a.cowNumber });
      }
    }
  }
  return { saved };
}

// ── Asking Pulse ──

type Link = { label: string; href: string };
const animalLink = (id: string, n: string): Link => ({ label: `Cow ${n}`, href: `/app/animals/${id}/timeline` });

const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'find_cow',
    description: 'One cow\u2019s record by her cow number: status, age, recent treatments, withholding, heats, matings and pregnancy test.',
    strict: true,
    input_schema: { type: 'object', properties: { cow_number: { type: 'string' } }, required: ['cow_number'], additionalProperties: false },
  },
  {
    name: 'treatments_between',
    description: 'Treatments started between two dates (YYYY-MM-DD, inclusive), optionally for one condition code. At most 100, newest first.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { from: { type: 'string' }, to: { type: 'string' }, condition_code: { type: ['string', 'null'] } },
      required: ['from', 'to', 'condition_code'], additionalProperties: false,
    },
  },
  {
    name: 'withholding_now',
    description: 'Cows whose milk or meat is under withholding right now, with when each is clear.',
    strict: true,
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'pasture_covers',
    description: 'Each paddock\u2019s most recent pasture walk cover (kg DM/ha) and its date.',
    strict: true,
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  },
  {
    name: 'milk_between',
    description: 'Milk recorded per day between two dates (YYYY-MM-DD, inclusive): litres, fat %, protein % and SCC.',
    strict: true,
    input_schema: {
      type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } },
      required: ['from', 'to'], additionalProperties: false,
    },
  },
];

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

async function runTool(farmId: string, name: string, input: any, links: Link[]): Promise<unknown> {
  switch (name) {
    case 'find_cow': {
      const n = String(input?.cow_number ?? '').trim();
      const cows = rowsOf(await db.execute(sql`
        SELECT id, COALESCE(NULLIF(visual_id, ''), cow_id) AS number, name, status, sex, breed, date_of_birth, year_born
        FROM animals WHERE farm_id = ${farmId} AND deleted_at IS NULL AND (visual_id = ${n} OR cow_id = ${n})
        ORDER BY (status = 'active') DESC LIMIT 3`)) as any[];
      if (!cows.length) return { found: false, cow_number: n };
      const c = cows[0];
      links.push(animalLink(c.id, c.number));
      const treatments = rowsOf(await db.execute(sql`
        SELECT left(t.date_time, 10) AS day, COALESCE(k.name, t.condition) AS condition, p.name AS medicine, t.status,
               t.milk_clear_at, t.meat_clear_at
        FROM animal_treatments t LEFT JOIN conditions k ON k.id = t.condition_id LEFT JOIN products p ON p.id = t.product_id
        WHERE t.animal_id = ${c.id} AND t.deleted_at IS NULL ORDER BY t.date_time DESC LIMIT 10`)) as any[];
      const heats = rowsOf(await db.execute(sql`
        SELECT detection_date::text AS day FROM heat_records WHERE animal_id = ${c.id} AND NOT coalesce(is_predicted, false)
        ORDER BY detection_date DESC LIMIT 3`)) as any[];
      const matings = rowsOf(await db.execute(sql`
        SELECT breeding_date::text AS day, breeding_method AS method, pregnancy_result AS pregnancy, expected_calving_date::text AS due
        FROM breeding_records WHERE animal_id = ${c.id} ORDER BY breeding_date DESC LIMIT 3`)) as any[];
      const now = Date.now();
      return {
        found: true, more_with_this_number: cows.length > 1,
        cow: { number: c.number, name: c.name, status: c.status, sex: c.sex, breed: c.breed, born: c.date_of_birth ?? c.year_born },
        treatments: treatments.map(t => ({ day: t.day, condition: t.condition, medicine: t.medicine, status: t.status,
          milk_clear_at: iso(t.milk_clear_at), meat_clear_at: iso(t.meat_clear_at) })),
        milk_withheld_now: treatments.some(t => t.milk_clear_at && Date.parse(t.milk_clear_at) > now),
        heats, matings,
      };
    }
    case 'treatments_between': {
      if (!isDay(input?.from) || !isDay(input?.to)) return { error: 'Dates must be YYYY-MM-DD' };
      const code = typeof input?.condition_code === 'string' && input.condition_code ? input.condition_code : null;
      const rows = rowsOf(await db.execute(sql`
        SELECT a.id, COALESCE(NULLIF(a.visual_id, ''), a.cow_id) AS number, left(t.date_time, 10) AS day,
               k.code, COALESCE(k.name, t.condition) AS condition, p.name AS medicine
        FROM animal_treatments t JOIN animals a ON a.id = t.animal_id
        LEFT JOIN conditions k ON k.id = t.condition_id LEFT JOIN products p ON p.id = t.product_id
        WHERE t.farm_id = ${farmId} AND t.deleted_at IS NULL AND left(t.date_time, 10) BETWEEN ${input.from} AND ${input.to}
          AND (${code}::text IS NULL OR lower(k.code) = lower(${code}))
        ORDER BY t.date_time DESC LIMIT 100`)) as any[];
      rows.slice(0, 20).forEach(r => links.push(animalLink(r.id, r.number)));
      links.push({ label: 'Treatments', href: '/app/treatments' });
      return { count: rows.length, treatments: rows.map(r => ({ cow: r.number, day: r.day, code: r.code, condition: r.condition, medicine: r.medicine })) };
    }
    case 'withholding_now': {
      const rows = rowsOf(await db.execute(sql`
        SELECT a.id, COALESCE(NULLIF(a.visual_id, ''), a.cow_id) AS number,
               max(t.milk_clear_at) FILTER (WHERE t.milk_clear_at > now()) AS milk, max(t.meat_clear_at) FILTER (WHERE t.meat_clear_at > now()) AS meat
        FROM animal_treatments t JOIN animals a ON a.id = t.animal_id
        WHERE t.farm_id = ${farmId} AND t.deleted_at IS NULL AND (t.milk_clear_at > now() OR t.meat_clear_at > now())
        GROUP BY a.id, number ORDER BY number`)) as any[];
      rows.forEach(r => links.push(animalLink(r.id, r.number)));
      return { cows: rows.map(r => ({ cow: r.number, milk_clear_at: iso(r.milk), meat_clear_at: iso(r.meat) })) };
    }
    case 'pasture_covers': {
      const rows = rowsOf(await db.execute(sql`
        SELECT DISTINCT ON (p.id) p.name, m.measurement_date::text AS day, m.cover_kg_dm_ha AS cover
        FROM pastures p LEFT JOIN pasture_cover_measurements m ON m.pasture_id = p.id
        WHERE p.farm_id = ${farmId} AND p.deleted_at IS NULL ORDER BY p.id, m.measurement_date DESC NULLS LAST`)) as any[];
      links.push({ label: 'Pasture walk', href: '/app/pasture-walk' });
      return { paddocks: rows.map(r => ({ paddock: r.name, walked: r.day, cover_kg_dm_ha: r.cover })) };
    }
    case 'milk_between': {
      if (!isDay(input?.from) || !isDay(input?.to)) return { error: 'Dates must be YYYY-MM-DD' };
      const rows = rowsOf(await db.execute(sql`
        SELECT date::text AS day, sum(total_volume)::float AS litres, avg(average_fat)::float AS fat,
               avg(average_protein)::float AS protein, avg(average_somatic_cell_count)::float AS scc
        FROM milk_records WHERE farm_id = ${farmId} AND date BETWEEN ${input.from}::date AND ${input.to}::date
        GROUP BY date ORDER BY date LIMIT 400`)) as any[];
      links.push({ label: 'Milk production', href: '/app/milk-production' });
      return { days: rows };
    }
    default:
      return { error: `No tool called ${name}` };
  }
}

/** Keeps links to records the tools returned; any other link becomes plain text */
export function keepKnownLinks(text: string, links: Link[]) {
  const known = new Set(links.map(l => l.href));
  return text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (whole, label, href) => (known.has(href) ? whole : label));
}

export async function ask(farmId: string, question: unknown): Promise<AskResult> {
  await requireOn(farmId);
  if (typeof question !== 'string' || !question.trim()) throw new MapError('Ask a question first', 400);
  const today = await farmToday(farmId);
  const { name } = await farmSettings(farmId);
  const system = [
    `You answer questions about the dairy farm "${name}" in Pulse, its farm records app. Today is ${today} (New Zealand).`,
    'Answer only from what the tools return. If the records don\u2019t say, say so plainly; never guess or fill gaps.',
    'Keep answers short, in plain New Zealand English. Give numbers with units and dates.',
    'Link to each record you rely on with a markdown link using a href exactly as a tool gave it in "links"',
    '(e.g. [Cow 432](/app/animals/…/timeline)). Don\u2019t give vet, legal or financial advice: point to the records.',
  ].join('\n');
  const links: Link[] = [];
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: question.trim().slice(0, MAX_QUESTION) }];
  try {
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const response = await model.turn(system, messages, TOOLS);
      const uses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
      if (response.stop_reason !== 'tool_use' || !uses.length) {
        const text = response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map(b => b.text).join('\n').trim();
        const unique = Array.from(new Map(links.map(l => [l.href, l])).values());
        return { answer: keepKnownLinks(text || 'Pulse couldn\u2019t find an answer in the records.', unique), links: unique };
      }
      messages.push({ role: 'assistant', content: response.content as any });
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const use of uses) {
        const before = links.length;
        let result: unknown;
        try { result = await runTool(farmId, use.name, use.input, links); } catch (e: any) {
          logger.warn({ err: e, tool: use.name }, 'Assistant tool failed');
          result = { error: 'That record lookup failed' };
        }
        results.push({ type: 'tool_result', tool_use_id: use.id, content: JSON.stringify({ result, links: links.slice(before) }) });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (e) { apiProblem(e); }
  return { answer: 'That question needed more lookups than Pulse allows. Try asking something narrower.', links: [] };
}
