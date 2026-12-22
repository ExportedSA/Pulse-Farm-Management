// Farm environment plans and freshwater farm plans (build guide C4).
//
// A plan follows its region's template (farm-plan-templates.ts). It is built on the farm map: the
// waterways, springs, wetlands, critical source areas, erosion-prone areas and other features are
// drawn on the "Freshwater (farm plan)" layer, and land units are groups of paddocks, so the plan
// lists each unit's waterways from the map. Actions with a due date become jobs, and an action is
// done when its job is. Evidence is pulled from Pulse's own records: waterway fencing, riparian
// planting, nitrogen, effluent and the rest. Certification and auditing stay with the people the
// council approves; Pulse helps prepare the plan and keep the evidence.
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db';
import { farmPlanActions, farmPlanUnits, farmPlans, farms, jobAssignments, jobs } from '@shared/schema';
import {
  FRESHWATER_LAYER, FRESHWATER_TYPES, freshwaterType, isWaterbody, type FarmPlanTemplate,
} from '@shared/farm-plan';
import { assetType as assetTypeOf } from '@shared/map-assets';
import { rowsOf, isoUtc } from './farm-map';
import { templateFor } from './farm-plan-templates';
import { rangeSummary } from './season';
import { twelveMonthsTo } from './compliance-pack';
import { farmToday } from './stock';

export class FarmPlanError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const RISK_VALUES = ['low', 'medium', 'high'];
const day = (v: unknown) => (v == null ? null : String(v instanceof Date ? v.toISOString() : v).slice(0, 10));
const round1 = (n: number) => Math.round(n * 10) / 10;
const fmtM = (m: number) => `${Math.round(m).toLocaleString('en-NZ')} m`;
const fmtHa = (ha: number) => `${round1(ha).toLocaleString('en-NZ')} ha`;

function templateOf(key: string): FarmPlanTemplate {
  const t = templateFor(key);
  if (!t) throw new FarmPlanError('That region has no farm plan template', 404);
  return t;
}

// ----- The plan itself -----

async function planRow(farmId: string, id?: string) {
  const [row] = await db.select().from(farmPlans)
    .where(and(eq(farmPlans.farmId, farmId), id ? eq(farmPlans.id, id) : sql`${farmPlans.status} <> 'archived'`))
    .limit(1);
  return row ?? null;
}

async function mustPlan(farmId: string, id: string) {
  const row = await planRow(farmId, id);
  if (!row) throw new FarmPlanError('Farm plan not found', 404);
  return row;
}

export async function createPlan(farmId: string, userId: string, input: { templateKey: string; name?: string | null }) {
  const template = templateOf(input.templateKey);
  if (await planRow(farmId)) throw new FarmPlanError('This farm already has a farm plan. Archive it first to start a new one.', 409);
  const [farm] = await db.select({ name: farms.name, address: farms.address }).from(farms).where(eq(farms.id, farmId));
  // Start the property details from what Pulse knows; everything stays editable
  const details: Record<string, string> = {};
  const has = (k: string) => template.property.some(p => p.key === k);
  if (farm?.name && has('property_name')) details.property_name = farm.name;
  if (farm?.address && has('address')) details.address = farm.address;
  const [row] = await db.insert(farmPlans).values({
    farmId, templateKey: template.key, templateVersion: template.version,
    name: input.name?.trim() || `${template.title} – ${farm?.name ?? 'farm'}`.slice(0, 200),
    details, createdBy: userId,
  }).returning({ id: farmPlans.id });
  return row.id;
}

export async function updatePlan(farmId: string, id: string, input: {
  name?: string; status?: 'draft' | 'active' | 'archived'; details?: Record<string, string>; areas?: string[];
}) {
  const plan = await mustPlan(farmId, id);
  if (plan.status === 'archived') throw new FarmPlanError('This plan is archived', 409);
  const template = templateOf(plan.templateKey);
  const set: Partial<typeof farmPlans.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) set.name = input.name.trim().slice(0, 200) || plan.name;
  if (input.status) set.status = input.status;
  if (input.details) {
    const allowed = new Set([...template.property.map(p => p.key), ...template.certificationFields.map(f => f.key)]);
    const bad = Object.keys(input.details).find(k => !allowed.has(k));
    if (bad) throw new FarmPlanError(`"${bad}" isn't part of the ${template.region} template`);
    const merged = { ...plan.details, ...input.details };
    for (const k of Object.keys(merged)) if (!String(merged[k] ?? '').trim()) delete merged[k];
    set.details = merged;
  }
  if (input.areas) {
    const optional = new Set(template.areas.filter(a => a.optional).map(a => a.key));
    const bad = input.areas.find(k => !optional.has(k));
    if (bad) throw new FarmPlanError(`"${bad}" isn't an optional area in the ${template.region} template`);
    set.areas = Array.from(new Set(input.areas));
  }
  await db.update(farmPlans).set(set).where(and(eq(farmPlans.id, id), eq(farmPlans.farmId, farmId)));
}

/** What's in place for one target: the template's practices that apply, and notes */
export async function setAnswer(farmId: string, id: string, input: { areaKey: string; targetCode: string; practices: string[]; notes?: string | null }) {
  const plan = await mustPlan(farmId, id);
  if (plan.status === 'archived') throw new FarmPlanError('This plan is archived', 409);
  const template = templateOf(plan.templateKey);
  const target = template.areas.find(a => a.key === input.areaKey)?.targets.find(t => t.code === input.targetCode);
  if (!target) throw new FarmPlanError('That target isn\'t in this plan\'s template', 404);
  const known = new Set(target.practices.map(p => p.text));
  const bad = input.practices.find(p => !known.has(p));
  if (bad) throw new FarmPlanError(`"${bad.slice(0, 60)}" isn't one of this target's practices`);
  const answers = { ...plan.answers };
  const key = `${input.areaKey}:${input.targetCode}`;
  const notes = input.notes?.trim() || undefined;
  if (!input.practices.length && !notes) delete answers[key];
  else answers[key] = { practices: Array.from(new Set(input.practices)), ...(notes ? { notes } : {}) };
  await db.update(farmPlans).set({ answers, updatedAt: new Date() }).where(and(eq(farmPlans.id, id), eq(farmPlans.farmId, farmId)));
}

/** Moves the plan onto the template's current version (after a council changes its guidance) */
export async function adoptTemplateVersion(farmId: string, id: string) {
  const plan = await mustPlan(farmId, id);
  const template = templateOf(plan.templateKey);
  await db.update(farmPlans).set({ templateVersion: template.version, updatedAt: new Date() })
    .where(and(eq(farmPlans.id, id), eq(farmPlans.farmId, farmId)));
}

// ----- Land units -----

export interface UnitInput {
  name: string; pastureIds: string[]; landUse?: string | null; irrigated?: boolean; winterGrazing?: boolean; effluent?: boolean;
  risks?: Record<string, string>; strengths?: string | null; weaknesses?: string | null; notes?: string | null;
}

async function checkUnit(farmId: string, template: FarmPlanTemplate, input: Partial<UnitInput>) {
  if (input.pastureIds?.length) {
    const ids = Array.from(new Set(input.pastureIds));
    const found = rowsOf(await db.execute(sql`
      SELECT id FROM pastures WHERE farm_id = ${farmId} AND deleted_at IS NULL AND id IN (${sql.join(ids.map(i => sql`${i}::uuid`), sql`, `)})`));
    if (found.length !== ids.length) throw new FarmPlanError('One of those paddocks isn\'t on this farm', 404);
    input.pastureIds = ids;
  }
  if (input.risks) {
    const cols = new Set(template.riskColumns.map(c => c.key));
    for (const [k, v] of Object.entries(input.risks)) {
      if (!cols.has(k)) throw new FarmPlanError(`"${k}" isn't a risk in the ${template.region} template`);
      if (v && !RISK_VALUES.includes(v)) throw new FarmPlanError('Risk must be low, medium or high');
    }
    input.risks = Object.fromEntries(Object.entries(input.risks).filter(([, v]) => !!v));
  }
}

const unitValues = (input: Partial<UnitInput>) => ({
  ...(input.name !== undefined ? { name: input.name.trim().slice(0, 120) } : {}),
  ...(input.pastureIds !== undefined ? { pastureIds: input.pastureIds } : {}),
  ...(input.landUse !== undefined ? { landUse: input.landUse?.trim().slice(0, 120) || null } : {}),
  ...(input.irrigated !== undefined ? { irrigated: input.irrigated } : {}),
  ...(input.winterGrazing !== undefined ? { winterGrazing: input.winterGrazing } : {}),
  ...(input.effluent !== undefined ? { effluent: input.effluent } : {}),
  ...(input.risks !== undefined ? { risks: input.risks } : {}),
  ...(input.strengths !== undefined ? { strengths: input.strengths?.trim() || null } : {}),
  ...(input.weaknesses !== undefined ? { weaknesses: input.weaknesses?.trim() || null } : {}),
  ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
});

export async function addUnit(farmId: string, planId: string, input: UnitInput) {
  const plan = await mustPlan(farmId, planId);
  if (plan.status === 'archived') throw new FarmPlanError('This plan is archived', 409);
  await checkUnit(farmId, templateOf(plan.templateKey), input);
  const [{ n }] = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM farm_plan_units WHERE plan_id = ${planId}`));
  const [row] = await db.insert(farmPlanUnits).values({ farmId, planId, sortOrder: n, ...unitValues(input), name: input.name.trim().slice(0, 120) })
    .returning({ id: farmPlanUnits.id });
  return row.id;
}

export async function updateUnit(farmId: string, unitId: string, input: Partial<UnitInput>) {
  const [unit] = await db.select().from(farmPlanUnits).where(and(eq(farmPlanUnits.id, unitId), eq(farmPlanUnits.farmId, farmId)));
  if (!unit) throw new FarmPlanError('Land unit not found', 404);
  const plan = await mustPlan(farmId, unit.planId);
  if (plan.status === 'archived') throw new FarmPlanError('This plan is archived', 409);
  await checkUnit(farmId, templateOf(plan.templateKey), input);
  const values = unitValues(input);
  if (values.name === '') throw new FarmPlanError('Give the land unit a name');
  if (Object.keys(values).length) await db.update(farmPlanUnits).set(values).where(eq(farmPlanUnits.id, unitId));
}

export async function deleteUnit(farmId: string, unitId: string) {
  const [unit] = await db.select({ planId: farmPlanUnits.planId }).from(farmPlanUnits).where(and(eq(farmPlanUnits.id, unitId), eq(farmPlanUnits.farmId, farmId)));
  if (!unit) throw new FarmPlanError('Land unit not found', 404);
  await db.execute(sql`UPDATE farm_plan_actions SET unit_ids = unit_ids - ${unitId}::text WHERE plan_id = ${unit.planId} AND unit_ids ? ${unitId}::text`);
  await db.delete(farmPlanUnits).where(eq(farmPlanUnits.id, unitId));
}

// ----- Actions, and the jobs they become -----

export interface ActionInput {
  text: string; areaKey?: string | null; targetCode?: string | null; category?: string | null; existing?: boolean;
  unitIds?: string[]; mapFeatureId?: string | null; dueDate?: string | null; notes?: string | null;
  state?: 'planned' | 'in_progress' | 'done' | 'cancelled';
}

async function checkAction(farmId: string, planId: string, template: FarmPlanTemplate, input: Partial<ActionInput>) {
  if (input.areaKey) {
    const area = template.areas.find(a => a.key === input.areaKey);
    if (!area) throw new FarmPlanError('That management area isn\'t in this plan\'s template');
    if (input.targetCode && !area.targets.some(t => t.code === input.targetCode)) throw new FarmPlanError('That target isn\'t in this management area');
  } else if (input.targetCode) throw new FarmPlanError('Choose the management area for that target');
  if (input.category && !template.actionCategories.some(c => c.key === input.category)) {
    throw new FarmPlanError(template.actionCategories.length ? 'Choose catchment, regulated or supplementary' : 'This template has no action categories');
  }
  if (input.unitIds?.length) {
    const ids = Array.from(new Set(input.unitIds));
    const found = rowsOf(await db.execute(sql`
      SELECT id FROM farm_plan_units WHERE plan_id = ${planId} AND id IN (${sql.join(ids.map(i => sql`${i}::uuid`), sql`, `)})`));
    if (found.length !== ids.length) throw new FarmPlanError('One of those land units isn\'t in this plan', 404);
    input.unitIds = ids;
  }
  if (input.mapFeatureId) {
    const [f] = rowsOf(await db.execute(sql`SELECT id FROM map_features WHERE id = ${input.mapFeatureId} AND farm_id = ${farmId} AND deleted_at IS NULL`));
    if (!f) throw new FarmPlanError('That map feature isn\'t on this farm', 404);
  }
}

const actionValues = (input: Partial<ActionInput>) => ({
  ...(input.text !== undefined ? { text: input.text.trim().slice(0, 500) } : {}),
  ...(input.areaKey !== undefined ? { areaKey: input.areaKey || null } : {}),
  ...(input.targetCode !== undefined ? { targetCode: input.targetCode || null } : {}),
  ...(input.category !== undefined ? { category: input.category || null } : {}),
  ...(input.existing !== undefined ? { existing: input.existing } : {}),
  ...(input.unitIds !== undefined ? { unitIds: input.unitIds } : {}),
  ...(input.mapFeatureId !== undefined ? { mapFeatureId: input.mapFeatureId || null } : {}),
  ...(input.dueDate !== undefined ? { dueDate: input.dueDate || null } : {}),
  ...(input.notes !== undefined ? { notes: input.notes?.trim() || null } : {}),
});

export async function addAction(farmId: string, userId: string, planId: string, input: ActionInput & { makeJob?: boolean }) {
  const plan = await mustPlan(farmId, planId);
  if (plan.status === 'archived') throw new FarmPlanError('This plan is archived', 409);
  await checkAction(farmId, planId, templateOf(plan.templateKey), input);
  if (!input.text.trim()) throw new FarmPlanError('Say what the action is');
  const [row] = await db.insert(farmPlanActions).values({
    farmId, planId, createdBy: userId, ...actionValues(input), text: input.text.trim().slice(0, 500),
    state: input.existing ? 'done' : 'planned',
  }).returning({ id: farmPlanActions.id });
  // A new action with a due date becomes a job straight away unless asked not to
  if (input.makeJob !== false && input.dueDate && !input.existing) await makeActionJob(farmId, userId, row.id);
  return row.id;
}

export async function updateAction(farmId: string, actionId: string, input: Partial<ActionInput>) {
  const [action] = await db.select().from(farmPlanActions).where(and(eq(farmPlanActions.id, actionId), eq(farmPlanActions.farmId, farmId)));
  if (!action) throw new FarmPlanError('Action not found', 404);
  const plan = await mustPlan(farmId, action.planId);
  await checkAction(farmId, action.planId, templateOf(plan.templateKey), input);
  const values: Record<string, unknown> = { ...actionValues(input), updatedAt: new Date() };
  if (values.text === '') throw new FarmPlanError('Say what the action is');
  if (input.state) {
    // An action with a job follows its job; only one without a job is marked by hand (cancelling is always allowed)
    if (action.jobId && input.state !== 'cancelled') throw new FarmPlanError('This action follows its job: mark the job done instead', 409);
    values.state = input.state;
    values.doneAt = input.state === 'done' ? new Date() : null;
  }
  await db.update(farmPlanActions).set(values).where(eq(farmPlanActions.id, actionId));
  // Keep the job's date in step with the action's
  if (action.jobId && input.dueDate) {
    await db.update(jobs).set({ dueDate: new Date(input.dueDate), startDate: new Date(input.dueDate), updatedAt: new Date() } as any)
      .where(and(eq(jobs.id, action.jobId), eq(jobs.farmId, farmId)));
  }
}

export async function deleteAction(farmId: string, actionId: string) {
  const res = rowsOf(await db.execute(sql`DELETE FROM farm_plan_actions WHERE id = ${actionId} AND farm_id = ${farmId} RETURNING id`));
  if (!res.length) throw new FarmPlanError('Action not found', 404);
}

/** Makes the action a job on the jobs board, due on the action's date, pinned where the action is */
export async function makeActionJob(farmId: string, userId: string, actionId: string) {
  const [action] = await db.select().from(farmPlanActions).where(and(eq(farmPlanActions.id, actionId), eq(farmPlanActions.farmId, farmId)));
  if (!action) throw new FarmPlanError('Action not found', 404);
  if (action.jobId) throw new FarmPlanError('This action already has a job', 409);
  if (!action.dueDate) throw new FarmPlanError('Give the action a due date first');
  if (action.state === 'done' || action.state === 'cancelled') throw new FarmPlanError(`This action is ${action.state}`, 409);
  const plan = await mustPlan(farmId, action.planId);
  const template = templateOf(plan.templateKey);
  const area = template.areas.find(a => a.key === action.areaKey);
  const target = area?.targets.find(t => t.code === action.targetCode);

  return db.transaction(async tx => {
    // Where the job is: the map feature it's for, else the first paddock of its first land unit
    const [where] = action.mapFeatureId ? rowsOf(await tx.execute(sql`
      SELECT ST_Y(pt) AS lat, ST_X(pt) AS lng, f.name,
             (SELECT b.pasture_id FROM paddock_boundaries b JOIN pastures p ON p.id = b.pasture_id
              WHERE b.farm_id = ${farmId} AND b.valid_to IS NULL AND p.deleted_at IS NULL AND ST_Intersects(b.geom::geometry, pt) LIMIT 1) AS pasture
      FROM (SELECT name, CASE WHEN GeometryType(geom::geometry) IN ('LINESTRING') THEN ST_LineInterpolatePoint(geom::geometry, 0.5)
                              WHEN GeometryType(geom::geometry) IN ('POINT') THEN geom::geometry
                              ELSE ST_PointOnSurface(geom::geometry) END AS pt
            FROM map_features WHERE id = ${action.mapFeatureId}) f`)) : [];
    let pasture: string | null = where?.pasture ?? null;
    if (!pasture && action.unitIds.length) {
      const [u] = rowsOf(await tx.execute(sql`SELECT pasture_ids->>0 AS p FROM farm_plan_units WHERE id = ${action.unitIds[0]}`));
      pasture = u?.p ?? null;
    }
    const lines = [
      `From the farm plan "${plan.name}".`,
      area ? `${area.title}${target ? `, target ${target.code}: ${target.text}` : ''}` : null,
      action.notes,
    ].filter(Boolean) as string[];
    const due = new Date(action.dueDate!);
    const [job] = await tx.insert(jobs).values({
      farmId, createdById: userId,
      title: `Farm plan: ${action.text}`.slice(0, 255),
      description: lines.join('\n'),
      category: 'environment', status: 'open', priority: 'medium',
      pastureId: pasture,
      latitude: where ? String(where.lat) : null,
      longitude: where ? String(where.lng) : null,
      location: where?.name ?? undefined,
      mapFeatureId: action.mapFeatureId ?? null,
      // Job dates are midnight UTC of the day
      dueDate: due, startDate: due,
      tags: ['Farm plan'],
    } as any).returning({ id: jobs.id });
    await tx.insert(jobAssignments).values({ jobId: job.id, userId });
    await tx.update(farmPlanActions).set({ jobId: job.id, updatedAt: new Date() }).where(eq(farmPlanActions.id, actionId));
    return job.id as string;
  });
}

/** An action with a job is as far along as its job */
function actionState(stored: string, job: { status: string } | null): 'planned' | 'in_progress' | 'done' | 'cancelled' {
  if (stored === 'cancelled') return 'cancelled';
  if (!job) return stored as any;
  if (job.status === 'completed') return 'done';
  if (job.status === 'cancelled') return 'cancelled';
  if (job.status === 'in_progress') return 'in_progress';
  return 'planned';
}

// ----- What's on the map -----

export async function freshwaterFeatures(farmId: string) {
  const rows = rowsOf(await db.execute(sql`
    SELECT f.id, f.name, f.notes, f.kind, f.properties, ST_AsGeoJSON(f.geom)::json AS geometry,
           CASE WHEN GeometryType(f.geom::geometry) IN ('LINESTRING', 'MULTILINESTRING') THEN ST_Length(f.geom) END AS length_m,
           CASE WHEN GeometryType(f.geom::geometry) IN ('POLYGON', 'MULTIPOLYGON') THEN ST_Area(f.geom) / 10000 END AS area_ha,
           (SELECT COALESCE(json_agg(json_build_object('id', p.id, 'name', p.name) ORDER BY p.name), '[]'::json)
            FROM paddock_boundaries b JOIN pastures p ON p.id = b.pasture_id
            WHERE b.farm_id = f.farm_id AND b.valid_to IS NULL AND p.deleted_at IS NULL AND ST_Intersects(b.geom, f.geom)) AS paddocks
    FROM map_features f JOIN map_layers l ON l.id = f.layer_id
    WHERE f.farm_id = ${farmId} AND f.deleted_at IS NULL AND l.key = ${FRESHWATER_LAYER} AND l.archived_at IS NULL
      AND f.properties ? 'waterType'
    ORDER BY f.properties->>'waterType', f.name`));
  return rows.map(r => {
    const t = freshwaterType(r.properties?.waterType);
    return {
      id: r.id as string, name: (r.name as string | null) || t?.label || 'Feature', waterType: r.properties?.waterType as string,
      label: t?.label ?? r.properties?.waterType, kind: r.kind as string, geometry: r.geometry,
      lengthM: r.length_m != null ? Math.round(Number(r.length_m)) : null,
      areaHa: r.area_ha != null ? Math.round(Number(r.area_ha) * 1000) / 1000 : null,
      stockExcluded: (r.properties?.stockExcluded ?? null) as string | null,
      flow: (r.properties?.flow ?? null) as string | null,
      crossingType: (r.properties?.crossingType ?? null) as string | null,
      risk: (r.properties?.risk ?? null) as string | null,
      plantedOn: (r.properties?.plantedOn ?? null) as string | null,
      notes: r.notes as string | null,
      paddocks: (r.paddocks ?? []) as { id: string; name: string }[],
    };
  });
}
export type FreshwaterFeature = Awaited<ReturnType<typeof freshwaterFeatures>>[number];

async function mapAssets(farmId: string) {
  return rowsOf(await db.execute(sql`
    SELECT id, name, asset_type AS "assetType", kind, ST_AsGeoJSON(geom)::json AS geometry
    FROM map_features WHERE farm_id = ${farmId} AND deleted_at IS NULL AND asset_type IS NOT NULL
    ORDER BY asset_type, name`)).map(r => ({
      id: r.id as string, name: (r.name as string | null) || assetTypeOf(r.assetType)?.label || 'Asset',
      assetType: r.assetType as string, label: assetTypeOf(r.assetType)?.label ?? r.assetType, kind: r.kind as string, geometry: r.geometry,
    }));
}

async function paddockShapes(farmId: string) {
  return rowsOf(await db.execute(sql`
    SELECT p.id, p.name, p.area, ST_AsGeoJSON(b.geom)::json AS geometry, b.area_ha
    FROM pastures p LEFT JOIN paddock_boundaries b ON b.pasture_id = p.id AND b.valid_to IS NULL
    WHERE p.farm_id = ${farmId} AND p.deleted_at IS NULL
    ORDER BY p.name`)).map(r => ({
      id: r.id as string, name: r.name as string, geometry: r.geometry ?? null,
      areaHa: r.area_ha != null ? Number(r.area_ha) : r.area != null ? Number(r.area) : null,
    }));
}

async function layerCounts(farmId: string) {
  const rows = rowsOf(await db.execute(sql`
    SELECT l.key, count(f.id)::int AS n,
           COALESCE(sum(CASE WHEN GeometryType(f.geom::geometry) IN ('LINESTRING', 'MULTILINESTRING') THEN ST_Length(f.geom) END), 0) AS length_m
    FROM map_layers l JOIN map_features f ON f.layer_id = l.id AND f.deleted_at IS NULL
    WHERE l.farm_id = ${farmId} AND l.archived_at IS NULL AND l.key IN ('boundary', 'fences', 'effluent', 'exclusions')
    GROUP BY l.key`));
  return Object.fromEntries(rows.map(r => [r.key, { n: Number(r.n), lengthM: Number(r.length_m) }])) as Record<string, { n: number; lengthM: number }>;
}

// ----- Evidence from Pulse's records -----

export interface EvidenceBlock { key: string; title: string; lines: string[] }

/** Evidence shown for templates with no management areas of their own */
const DEFAULT_EVIDENCE = ['waterways', 'fences', 'riparian', 'crossings', 'csa', 'erosion', 'nitrogen', 'fertiliser', 'effluent', 'point_sources', 'certifications'];

async function evidence(farmId: string, keys: string[], features: FreshwaterFeature[], assets: Awaited<ReturnType<typeof mapAssets>>,
  layers: Record<string, { n: number; lengthM: number }>, period: { from: string; to: string }): Promise<EvidenceBlock[]> {
  const ofType = (...types: string[]) => features.filter(f => types.includes(f.waterType));
  const assetsOf = (...types: string[]) => assets.filter(a => types.includes(a.assetType));
  const out: EvidenceBlock[] = [];
  const periodText = `${period.from} to ${period.to}`;
  for (const key of Array.from(new Set(keys))) {
    switch (key) {
      case 'waterways': {
        const water = features.filter(f => isWaterbody(f.waterType));
        const lines: string[] = [];
        if (!water.length) lines.push('No rivers, streams, drains, wetlands, springs or ponds are marked on the farm map yet.');
        for (const t of FRESHWATER_TYPES.filter(t => t.water)) {
          const fs = water.filter(f => f.waterType === t.key);
          if (!fs.length) continue;
          const len = fs.reduce((s, f) => s + (f.lengthM ?? 0), 0);
          const by = (v: string | null) => fs.filter(f => (f.stockExcluded ?? null) === v);
          const part = (v: string | null, label: string) => {
            const g = by(v);
            if (!g.length) return null;
            const l = g.reduce((s, f) => s + (f.lengthM ?? 0), 0);
            return `${label} ${g.length}${l ? ` (${fmtM(l)})` : ''}`;
          };
          const parts = [part('yes', 'stock excluded'), part('partly', 'partly fenced'), part('no', 'not fenced'), part(null, 'fencing not recorded')].filter(Boolean).join('; ');
          lines.push(`${t.label}: ${fs.length}${len ? `, ${fmtM(len)}` : ''}. ${parts.charAt(0).toUpperCase()}${parts.slice(1)}.`);
        }
        const open = water.filter(f => f.stockExcluded === 'no' || f.stockExcluded === 'partly');
        if (open.length) lines.push(`Not fully fenced: ${open.map(f => `${f.name}${f.paddocks.length ? ` (${f.paddocks.map(p => p.name).join(', ')})` : ''}`).join('; ')}.`);
        out.push({ key, title: 'Waterways on the farm map, and stock exclusion', lines });
        break;
      }
      case 'fences': {
        const fences = layers.fences;
        const works = rowsOf(await db.execute(sql`
          SELECT count(*)::int AS n, COALESCE(sum(length_m), 0) AS m FROM capital_works
          WHERE farm_id = ${farmId} AND kind = 'fence' AND status = 'done' AND completed_at >= ${period.from}::date`))[0];
        out.push({ key, title: 'Fencing', lines: [
          fences?.n ? `Fence lines on the map: ${fences.n}, ${fmtM(fences.lengthM)}.` : 'No fence lines drawn on the farm map.',
          Number(works?.n) ? `New fences finished through the fence planner (${periodText}): ${works.n}, ${fmtM(Number(works.m))}.` : `No fences finished through the fence planner in ${periodText}.`,
        ] });
        break;
      }
      case 'riparian': {
        const r = ofType('riparian_planting');
        const ha = r.reduce((s, f) => s + (f.areaHa ?? 0), 0);
        const m = r.reduce((s, f) => s + (f.lengthM ?? 0), 0);
        const dated = r.filter(f => f.plantedOn).sort((a, b) => b.plantedOn!.localeCompare(a.plantedOn!));
        out.push({ key, title: 'Riparian planting', lines: r.length
          ? [`Riparian plantings on the map: ${r.length}${ha ? `, ${fmtHa(ha)}` : ''}${m ? `, ${fmtM(m)} of margin` : ''}.`,
             dated.length ? `Most recent planting: ${dated[0].name}, planted ${dated[0].plantedOn}.` : 'No planting dates recorded.']
          : ['No riparian plantings marked on the farm map yet.'] });
        break;
      }
      case 'crossings': {
        const c = ofType('crossing');
        const types = new Map<string, number>();
        for (const f of c) types.set(f.crossingType ?? 'type not recorded', (types.get(f.crossingType ?? 'type not recorded') ?? 0) + 1);
        const culverts = assetsOf('culvert', 'bridge');
        out.push({ key, title: 'Stock crossings', lines: [
          c.length ? `Stock crossings on the map: ${c.length} (${Array.from(types, ([k, n]) => `${k} ${n}`).join(', ')}).` : 'No stock crossings marked on the farm map.',
          culverts.length ? `Culverts and bridges in farm assets: ${culverts.length}.` : 'No culverts or bridges in farm assets.',
        ] });
        break;
      }
      case 'csa': {
        const c = ofType('csa');
        out.push({ key, title: 'Critical source areas', lines: c.length
          ? [`Critical source areas mapped: ${c.length}${c.some(f => f.areaHa) ? `, ${fmtHa(c.reduce((s, f) => s + (f.areaHa ?? 0), 0))}` : ''}.`,
             ...c.map(f => `${f.name}${f.risk ? ` (${f.risk} risk)` : ''}${f.paddocks.length ? `: ${f.paddocks.map(p => p.name).join(', ')}` : ''}`)]
          : ['No critical source areas marked on the farm map yet.'] });
        break;
      }
      case 'erosion': {
        const e = ofType('erosion');
        const c = ofType('erosion_control');
        out.push({ key, title: 'Erosion', lines: [
          e.length ? `Erosion-prone areas mapped: ${e.length}${e.some(f => f.areaHa) ? `, ${fmtHa(e.reduce((s, f) => s + (f.areaHa ?? 0), 0))}` : ''}.` : 'No erosion-prone areas marked on the farm map.',
          c.length ? `Erosion control plantings or works: ${c.length}.` : 'No erosion control plantings or works marked.',
        ] });
        break;
      }
      case 'nitrogen': {
        const s = await rangeSummary(farmId, new Date(`${period.from}T00:00:00Z`), new Date(`${period.to}T23:59:59Z`));
        const n = s.nitrogen as any;
        const lines = [`Synthetic nitrogen ${periodText}: ${n.syntheticKgPerHa ?? '–'} kg N/ha averaged over the effective area (NES-F cap ${n.capKgPerHa} kg N/ha/year).`];
        if (n.byPaddock?.length) lines.push(`Highest paddocks: ${n.byPaddock.slice(0, 3).map((p: any) => `${p.name} ${p.kgPerHa} kg N/ha`).join(', ')}.`);
        if (n.effluentKg) lines.push(`Nitrogen from effluent: ${n.effluentKg} kg.`);
        out.push({ key, title: 'Nitrogen (from fertiliser and effluent records)', lines });
        break;
      }
      case 'fertiliser': {
        const [r] = rowsOf(await db.execute(sql`
          SELECT count(*)::int AS n,
                 count(*) FILTER (WHERE COALESCE(details->>'docketNumber', '') <> '')::int AS dockets,
                 count(*) FILTER (WHERE area IS NOT NULL OR latitude IS NOT NULL)::int AS placed
          FROM farm_records WHERE farm_id = ${farmId} AND type = 'fertiliser' AND deleted_at IS NULL
            AND occurred_at >= ${period.from}::date AND occurred_at < ${period.to}::date + 1`));
        out.push({ key, title: 'Fertiliser records', lines: [
          `Fertiliser applications recorded ${periodText}: ${r.n}; with a docket number: ${r.dockets}; with a mapped area or GPS point: ${r.placed}.`,
        ] });
        break;
      }
      case 'effluent': {
        const [r] = rowsOf(await db.execute(sql`
          SELECT count(*)::int AS n, COALESCE(sum(area_ha), 0) AS ha,
                 count(*) FILTER (WHERE COALESCE(details->>'soilCondition', '') <> '')::int AS soil
          FROM farm_records WHERE farm_id = ${farmId} AND type = 'effluent' AND deleted_at IS NULL
            AND occurred_at >= ${period.from}::date AND occurred_at < ${period.to}::date + 1`));
        out.push({ key, title: 'Effluent records', lines: [
          `Effluent applications recorded ${periodText}: ${r.n}${Number(r.ha) ? `, covering ${fmtHa(Number(r.ha))} in total` : ''}; with soil conditions noted: ${r.soil}.`,
          layers.exclusions?.n ? `Exclusion zones on the map: ${layers.exclusions.n}.` : 'No exclusion zones (setbacks) on the map.',
        ] });
        break;
      }
      case 'effluent_ponds': {
        const p = assetsOf('effluent_pond');
        out.push({ key, title: 'Effluent ponds', lines: [p.length ? `Effluent ponds in farm assets: ${p.map(a => a.name).join(', ')}.` : 'No effluent ponds in farm assets.'] });
        break;
      }
      case 'certifications': {
        const rows = rowsOf(await db.execute(sql`
          SELECT c.name, u.name AS person, c.expiry_date
          FROM staff_certifications c JOIN staff_profiles s ON s.id = c.staff_profile_id LEFT JOIN users u ON u.id = s.user_id
          WHERE s.farm_id = ${farmId} AND (c.expiry_date IS NULL OR c.expiry_date >= ${period.to}::date)
          ORDER BY c.name LIMIT 20`));
        out.push({ key, title: 'Staff training and certificates', lines: rows.length
          ? rows.map(r => `${r.name}${r.person ? ` – ${r.person}` : ''}${r.expiry_date ? ` (expires ${day(r.expiry_date)})` : ''}`)
          : ['No current training or certificates on staff profiles.'] });
        break;
      }
      case 'point_sources': {
        const p = ofType('offal_pit', 'silage_pit', 'rubbish_pit', 'chemical_store');
        out.push({ key, title: 'Point sources', lines: p.length
          ? p.map(f => `${f.label}: ${f.name}${f.paddocks.length ? ` (${f.paddocks.map(x => x.name).join(', ')})` : ''}`)
          : ['No offal pits, silage pits, rubbish pits or stores marked on the farm map.'] });
        break;
      }
      case 'water_assets': {
        const a = assetsOf('bore', 'water_line', 'trough');
        const takes = ofType('water_take');
        out.push({ key, title: 'Water supply', lines: [
          a.length ? `Farm assets: ${['bore', 'water_line', 'trough'].map(t => [t, a.filter(x => x.assetType === t).length] as const).filter(([, n]) => n).map(([t, n]) => `${assetTypeOf(t)?.label.toLowerCase()} ${n}`).join(', ')}.` : 'No bores, water lines or troughs in farm assets.',
          takes.length ? `Water takes or intakes on the map: ${takes.length}.` : 'No water takes marked on the map.',
        ] });
        break;
      }
      case 'mahinga_kai': {
        const m = ofType('mahinga_kai');
        out.push({ key, title: 'Mahinga kai sites', lines: m.length ? m.map(f => f.name) : ['No mahinga kai sites marked on the farm map.'] });
        break;
      }
      case 'springs_wetlands': {
        const s = ofType('spring', 'wetland');
        out.push({ key, title: 'Springs and wetlands', lines: s.length
          ? s.map(f => `${f.label}: ${f.name}${f.stockExcluded ? ` (${f.stockExcluded === 'yes' ? 'stock excluded' : f.stockExcluded === 'partly' ? 'partly fenced' : 'not fenced'})` : ''}`)
          : ['No springs or wetlands marked on the farm map.'] });
        break;
      }
    }
  }
  return out;
}

// ----- The whole plan, for the page and the export -----

export async function planView(farmId: string, id?: string) {
  const plan = await planRow(farmId, id);
  if (!plan) return null;
  const template = templateOf(plan.templateKey);
  const [features, assets, paddocks, layers, today] = await Promise.all([
    freshwaterFeatures(farmId), mapAssets(farmId), paddockShapes(farmId), layerCounts(farmId), farmToday(farmId),
  ]);
  const period = twelveMonthsTo(today);
  const paddockById = new Map(paddocks.map(p => [p.id, p]));

  const unitRows = await db.select().from(farmPlanUnits).where(eq(farmPlanUnits.planId, plan.id)).orderBy(farmPlanUnits.sortOrder, farmPlanUnits.createdAt);
  const units = unitRows.map(u => {
    const ps = u.pastureIds.map(pid => paddockById.get(pid)).filter(Boolean) as typeof paddocks;
    const inUnit = features.filter(f => f.paddocks.some(p => u.pastureIds.includes(p.id)));
    return {
      id: u.id, name: u.name, pastureIds: u.pastureIds,
      paddocks: ps.map(p => ({ id: p.id, name: p.name, areaHa: p.areaHa })),
      areaHa: ps.length ? round1(ps.reduce((s, p) => s + (p.areaHa ?? 0), 0)) : null,
      landUse: u.landUse, irrigated: u.irrigated, winterGrazing: u.winterGrazing, effluent: u.effluent,
      risks: u.risks, strengths: u.strengths, weaknesses: u.weaknesses, notes: u.notes,
      // What the map shows in this unit's paddocks
      features: inUnit.map(f => ({ id: f.id, name: f.name, waterType: f.waterType, label: f.label, stockExcluded: f.stockExcluded })),
      waterbodies: inUnit.filter(f => isWaterbody(f.waterType)).length,
    };
  });
  const unitName = new Map(units.map(u => [u.id, u.name]));

  const actionRows = rowsOf(await db.execute(sql`
    SELECT a.*, j.title AS job_title, j.status AS job_status, j.completed_at AS job_completed_at, f.name AS feature_name
    FROM farm_plan_actions a LEFT JOIN jobs j ON j.id = a.job_id LEFT JOIN map_features f ON f.id = a.map_feature_id
    WHERE a.plan_id = ${plan.id}
    ORDER BY a.due_date NULLS LAST, a.created_at`));
  const actions = actionRows.map(a => {
    const job = a.job_id ? { id: a.job_id as string, title: a.job_title as string, status: a.job_status as string, completedAt: isoUtc(a.job_completed_at) } : null;
    const state = actionState(a.state, job);
    const area = template.areas.find(x => x.key === a.area_key);
    return {
      id: a.id as string, text: a.text as string, areaKey: a.area_key as string | null, areaTitle: area?.title ?? null,
      targetCode: a.target_code as string | null, category: a.category as string | null, existing: !!a.existing,
      unitIds: (a.unit_ids ?? []) as string[], unitNames: ((a.unit_ids ?? []) as string[]).map(u => unitName.get(u)).filter(Boolean) as string[],
      mapFeatureId: a.map_feature_id as string | null, featureName: a.feature_name as string | null,
      dueDate: day(a.due_date), notes: a.notes as string | null,
      state, doneAt: state === 'done' ? (job?.completedAt ?? isoUtc(a.done_at)) : null,
      overdue: !!a.due_date && day(a.due_date)! < today && state !== 'done' && state !== 'cancelled',
      job,
    };
  });

  // The map checklist: which of the template's map contents Pulse already has
  const countOf = (source: string): number | null => {
    if (source.startsWith('water:')) return features.filter(f => f.waterType === source.slice(6)).length;
    if (source.startsWith('asset:')) return assets.filter(a => a.assetType === source.slice(6)).length;
    switch (source) {
      case 'paddocks': return paddocks.filter(p => p.geometry).length;
      case 'boundary': return layers.boundary?.n ?? 0;
      case 'fences': return layers.fences?.n ?? 0;
      case 'units': return units.length;
      case 'effluent_areas': return (layers.effluent?.n ?? 0);
      case 'exclusions': return layers.exclusions?.n ?? 0;
      case 'stock_excluded': return features.filter(f => isWaterbody(f.waterType) && f.stockExcluded).length;
      case 'actions_mapped': return actions.filter(a => a.mapFeatureId).length;
      default: return null;
    }
  };
  const mapChecklist = template.maps.map(m => {
    const counts = m.pulse.map(countOf).filter((n): n is number => n != null);
    return {
      key: m.key, label: m.label, required: m.required, ref: m.ref ?? null,
      inPulse: m.pulse.length > 0,
      count: counts.reduce((s, n) => s + n, 0),
      present: m.pulse.length ? counts.some(n => n > 0) : null, // null: not something Pulse holds; add it to the plan yourself
    };
  });

  const included = template.areas.filter(a => !a.optional || plan.areas.includes(a.key));
  const evidenceKeys = template.areas.length ? included.flatMap(a => a.pulseEvidence) : DEFAULT_EVIDENCE;
  const evidenceBlocks = await evidence(farmId, evidenceKeys, features, assets, layers, period);

  return {
    plan: {
      id: plan.id, name: plan.name, status: plan.status, templateKey: plan.templateKey, templateVersion: plan.templateVersion,
      details: plan.details, areas: plan.areas, answers: plan.answers,
      createdAt: isoUtc(plan.createdAt), updatedAt: isoUtc(plan.updatedAt),
    },
    template,
    templateChanged: plan.templateVersion !== template.version,
    period,
    today,
    units,
    features,
    assets,
    paddocks: paddocks.map(p => ({ id: p.id, name: p.name, areaHa: p.areaHa, hasBoundary: !!p.geometry })),
    paddockShapes: paddocks.filter(p => p.geometry),
    mapChecklist,
    actions,
    evidence: evidenceBlocks,
    includedAreas: included.map(a => a.key),
  };
}
export type PlanView = NonNullable<Awaited<ReturnType<typeof planView>>>;

export async function archivedPlans(farmId: string) {
  return db.select({ id: farmPlans.id, name: farmPlans.name, templateKey: farmPlans.templateKey, updatedAt: farmPlans.updatedAt })
    .from(farmPlans).where(and(eq(farmPlans.farmId, farmId), eq(farmPlans.status, 'archived')));
}
