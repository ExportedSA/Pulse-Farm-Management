import { sql, eq } from 'drizzle-orm';
import { db } from '../db';
import { jobs, jobAssignments, farms } from '@shared/schema';
import { farmClock } from './job-reminders';
import { ASSETS_LAYER } from '@shared/map-assets';
import { MapError, rowsOf, isoUtc, splitParts, splitPaddock, createFeature, ensureLayers, type Geo } from './farm-map';

// Fence and capital works planner (build guide M3). A planned fence, race or water line is a line
// on the farm map with its length measured on the ground. Its cost is that length times a rate per
// metre the farmer enters: Pulse never supplies a rate. A fence can be planned to split a paddock,
// and the plan previews the two paddocks it would make. The plan becomes a job; when the job is done
// the line goes onto the map and a planned split really splits the paddock (boundary history kept).

export const WORKS_KINDS = ['fence', 'race', 'water_line'] as const;
export type WorksKind = typeof WORKS_KINDS[number];

const KIND_LABEL: Record<WorksKind, string> = { fence: 'Build fence', race: 'Build race', water_line: 'Lay water line' };

export interface WorksInput {
  kind: WorksKind;
  name?: string | null;
  geometry: Geo;
  ratePerM?: number | null;
  fenceType?: string | null;
  splitsPastureId?: string | null;
  newPaddockName?: string | null;
  notes?: string | null;
}

function checkLine(geometry: Geo) {
  if (geometry?.type !== 'LineString' || !Array.isArray(geometry.coordinates) || geometry.coordinates.length < 2) {
    throw new MapError('Draw the line with at least two points');
  }
  for (const c of geometry.coordinates) {
    if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1]) || Math.abs(c[0]) > 180 || Math.abs(c[1]) > 90) {
      throw new MapError('Coordinates are out of range');
    }
  }
  // 2D only (some files and devices add a height)
  return { type: 'LineString', coordinates: geometry.coordinates.map((c: number[]) => [c[0], c[1]]) } as Geo;
}

const lineGeom = (line: Geo) => sql`ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(line)}), 4326)`;

// Metres to one decimal place (as stored), and the cost from them: metres × the farmer's rate
export const roundLength = (m: number) => Math.round(m * 10) / 10;
export const costOf = (lengthM: number, ratePerM: number | null | undefined) =>
  ratePerM == null ? null : Math.round(lengthM * ratePerM * 100) / 100;

async function lengthOf(tx: any, line: Geo) {
  const [row] = rowsOf(await tx.execute(sql`SELECT ST_Length((${lineGeom(line)})::geography) AS m`));
  return roundLength(Number(row.m));
}

async function farmPasture(tx: any, farmId: string, id: string) {
  const [p] = rowsOf(await tx.execute(sql`SELECT id, name FROM pastures WHERE id = ${id} AND farm_id = ${farmId} AND deleted_at IS NULL`));
  if (!p) throw new MapError('Paddock not found', 404);
  return p as { id: string; name: string };
}

/**
 * What a planned line measures and costs, the paddocks it crosses, and (for a split) the two
 * paddocks it would make. Nothing is saved.
 */
export async function previewWorks(farmId: string, input: { kind: WorksKind; geometry: Geo; ratePerM?: number | null; splitsPastureId?: string | null }) {
  const line = checkLine(input.geometry);
  return db.transaction(async tx => {
    const lengthM = await lengthOf(tx, line);
    // Paddocks whose current outline the line cuts across, so the planner can offer the split
    const crosses = rowsOf(await tx.execute(sql`
      SELECT p.id, p.name FROM paddock_boundaries b JOIN pastures p ON p.id = b.pasture_id
      WHERE b.farm_id = ${farmId} AND b.valid_to IS NULL AND p.deleted_at IS NULL
        AND ST_Crosses(${lineGeom(line)}, b.geom::geometry)
      ORDER BY p.paddock_number NULLS LAST, p.name`)) as { id: string; name: string }[];
    let split: { pastureId: string; pastureName: string; kept: { geometry: Geo; areaHa: number }; created: { geometry: Geo; areaHa: number } } | null = null;
    let splitError: string | null = null;
    if (input.splitsPastureId) {
      const p = await farmPasture(tx, farmId, input.splitsPastureId);
      try {
        const [kept, created] = await splitParts(tx, p.id, line);
        split = { pastureId: p.id, pastureName: p.name, kept: { geometry: kept.geometry, areaHa: kept.ha }, created: { geometry: created.geometry, areaHa: created.ha } };
      } catch (error) {
        if (!(error instanceof MapError)) throw error;
        splitError = error.message;
      }
    }
    return { lengthM, ratePerM: input.ratePerM ?? null, cost: costOf(lengthM, input.ratePerM), crosses, split, splitError };
  });
}

const SELECT_WORKS = sql`
  SELECT w.id, w.kind, w.name, w.length_m::float AS "lengthM", w.rate_per_m::float AS "ratePerM", w.fence_type AS "fenceType",
         w.splits_pasture_id AS "splitsPastureId", sp.name AS "splitsPastureName", w.new_paddock_name AS "newPaddockName",
         w.job_id AS "jobId", j.title AS "jobTitle", j.status AS "jobStatus", w.feature_id AS "featureId",
         CASE WHEN w.status = 'scheduled' AND w.job_id IS NULL THEN 'planned' ELSE w.status END AS status,
         w.result, w.notes, w.created_at AS "createdAt", w.completed_at AS "completedAt",
         ST_AsGeoJSON(w.geom, 7)::json AS geometry
  FROM capital_works w
  LEFT JOIN pastures sp ON sp.id = w.splits_pasture_id
  LEFT JOIN jobs j ON j.id = w.job_id`;

function toApi(r: any) {
  return { ...r, cost: costOf(Number(r.lengthM), r.ratePerM), createdAt: isoUtc(r.createdAt), completedAt: isoUtc(r.completedAt) };
}

export async function listWorks(farmId: string) {
  return rowsOf(await db.execute(sql`${SELECT_WORKS} WHERE w.farm_id = ${farmId} AND w.status <> 'cancelled' ORDER BY w.created_at DESC`)).map(toApi);
}

export async function getWorks(farmId: string, id: string) {
  const [row] = rowsOf(await db.execute(sql`${SELECT_WORKS} WHERE w.farm_id = ${farmId} AND w.id = ${id}`));
  if (!row) throw new MapError('Planned works not found', 404);
  return toApi(row);
}

// A split is only planned for a fence, needs a name for the new paddock, and must cut the paddock in two
async function checkSplit(tx: any, farmId: string, kind: WorksKind, line: Geo, pastureId: string | null | undefined, newName: string | null | undefined) {
  if (!pastureId) return;
  if (kind !== 'fence') throw new MapError('Only a fence can split a paddock');
  if (!newName?.trim()) throw new MapError('Name the new paddock the fence makes');
  await farmPasture(tx, farmId, pastureId);
  await splitParts(tx, pastureId, line);
}

export async function createWorks(farmId: string, userId: string, input: WorksInput) {
  if (!WORKS_KINDS.includes(input.kind)) throw new MapError('Plan a fence, race or water line');
  const line = checkLine(input.geometry);
  const id = await db.transaction(async tx => {
    await checkSplit(tx, farmId, input.kind, line, input.splitsPastureId, input.newPaddockName);
    const lengthM = await lengthOf(tx, line);
    if (lengthM < 1) throw new MapError('That line is too short');
    const [row] = rowsOf(await tx.execute(sql`
      INSERT INTO capital_works (farm_id, kind, name, geom, length_m, rate_per_m, fence_type, splits_pasture_id, new_paddock_name, notes, created_by)
      VALUES (${farmId}, ${input.kind}, ${input.name?.trim() || null}, (${lineGeom(line)})::geography, ${lengthM}, ${input.ratePerM ?? null},
              ${input.kind === 'fence' ? input.fenceType ?? null : null}, ${input.splitsPastureId ?? null},
              ${input.splitsPastureId ? input.newPaddockName!.trim() : null}, ${input.notes ?? null}, ${userId})
      RETURNING id`));
    return row.id as string;
  });
  return getWorks(farmId, id);
}

async function lockedWorks(tx: any, farmId: string, id: string) {
  const [w] = rowsOf(await tx.execute(sql`
    SELECT id, kind, status, job_id, splits_pasture_id, new_paddock_name, ST_AsGeoJSON(geom, 7)::json AS geometry
    FROM capital_works WHERE id = ${id} AND farm_id = ${farmId} FOR UPDATE`));
  if (!w) throw new MapError('Planned works not found', 404);
  return w;
}

/**
 * Change a plan before it's built (the line, rate, names, the paddock it splits)
 */
export async function updateWorks(farmId: string, id: string, input: Partial<Omit<WorksInput, 'kind'>>) {
  await db.transaction(async tx => {
    const w = await lockedWorks(tx, farmId, id);
    if (w.status === 'done' || w.status === 'cancelled') throw new MapError(`These works are ${w.status === 'done' ? 'finished' : 'cancelled'} and can't be changed`, 409);
    const line = input.geometry !== undefined ? checkLine(input.geometry) : w.geometry;
    const pastureId = input.splitsPastureId !== undefined ? input.splitsPastureId : w.splits_pasture_id;
    const newName = input.newPaddockName !== undefined ? input.newPaddockName : w.new_paddock_name;
    await checkSplit(tx, farmId, w.kind, line, pastureId, newName);
    const lengthM = await lengthOf(tx, line);
    if (lengthM < 1) throw new MapError('That line is too short');
    await tx.execute(sql`
      UPDATE capital_works SET
        geom = (${lineGeom(line)})::geography, length_m = ${lengthM},
        name = ${input.name !== undefined ? input.name?.trim() || null : sql`name`},
        rate_per_m = ${input.ratePerM !== undefined ? input.ratePerM : sql`rate_per_m`},
        fence_type = ${input.fenceType !== undefined && w.kind === 'fence' ? input.fenceType : sql`fence_type`},
        notes = ${input.notes !== undefined ? input.notes : sql`notes`},
        splits_pasture_id = ${pastureId ?? null},
        new_paddock_name = ${pastureId ? newName!.trim() : null},
        updated_at = now()
      WHERE id = ${id}`);
  });
  return getWorks(farmId, id);
}

/**
 * Cancel a plan that isn't built. Its job (if any) is left on the board for the farm to close.
 */
export async function cancelWorks(farmId: string, id: string) {
  await db.transaction(async tx => {
    const w = await lockedWorks(tx, farmId, id);
    if (w.status === 'done') throw new MapError('These works are finished and can\'t be cancelled', 409);
    await tx.execute(sql`UPDATE capital_works SET status = 'cancelled', updated_at = now() WHERE id = ${id}`);
  });
  return { ok: true };
}

const money = (n: number) => `$${n.toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Put the plan on the Jobs board: one job, pinned halfway along the line, in the paddock it splits
 * (or the one its middle is in), with the length and cost in its notes
 */
export async function makeJob(farmId: string, userId: string, id: string, input: { dueDate?: string | null } = {}) {
  const works = await getWorks(farmId, id);
  if (works.status !== 'planned') throw new MapError(works.status === 'scheduled' ? 'These works already have a job' : `These works are ${works.status}`, 409);
  const jobId = await db.transaction(async tx => {
    await lockedWorks(tx, farmId, id);
    const [farm] = await tx.select({ timezone: farms.timezone }).from(farms).where(eq(farms.id, farmId));
    const [mid] = rowsOf(await tx.execute(sql`
      SELECT ST_Y(m) AS lat, ST_X(m) AS lng,
             (SELECT b.pasture_id FROM paddock_boundaries b JOIN pastures p ON p.id = b.pasture_id
              WHERE b.farm_id = ${farmId} AND b.valid_to IS NULL AND p.deleted_at IS NULL AND ST_Intersects(b.geom::geometry, m) LIMIT 1) AS pasture
      FROM (SELECT ST_LineInterpolatePoint(geom::geometry, 0.5) AS m FROM capital_works WHERE id = ${id}) x`));
    const title = `${KIND_LABEL[works.kind as WorksKind]}${works.name ? `: ${works.name}` : ''}`.slice(0, 255);
    const lines = [`Length: ${works.lengthM.toLocaleString('en-NZ')} m`];
    if (works.fenceType) lines.push(`Fence type: ${works.fenceType}`);
    if (works.cost != null) lines.push(`Cost: ${works.lengthM.toLocaleString('en-NZ')} m × ${money(works.ratePerM)}/m (rate entered by the farm) = ${money(works.cost)}`);
    if (works.splitsPastureId) lines.push(`Splits ${works.splitsPastureName}; the new paddock will be "${works.newPaddockName}". The paddock is split on the map when this job is marked done.`);
    if (works.notes) lines.push(works.notes);
    const [job] = await tx.insert(jobs).values({
      farmId,
      createdById: userId,
      title,
      description: lines.join('\n'),
      category: 'maintenance',
      status: 'open',
      priority: 'medium',
      pastureId: works.splitsPastureId ?? mid?.pasture ?? null,
      latitude: mid ? String(mid.lat) : null,
      longitude: mid ? String(mid.lng) : null,
      location: works.name ?? undefined,
      // Job dates are stored as midnight UTC of the day; no date given: today on the farm
      startDate: new Date(input.dueDate ?? farmClock(farm?.timezone ?? null).day),
      tags: ['Capital works'],
    }).returning({ id: jobs.id });
    // Given to whoever planned it; the board can reassign it
    await tx.insert(jobAssignments).values({ jobId: job.id, userId });
    await tx.execute(sql`UPDATE capital_works SET status = 'scheduled', job_id = ${job.id}, updated_at = now() WHERE id = ${id}`);
    return job.id as string;
  });
  return { jobId, works: await getWorks(farmId, id) };
}

async function layerId(farmId: string, key: string) {
  await ensureLayers(farmId);
  const [l] = rowsOf(await db.execute(sql`SELECT id FROM map_layers WHERE farm_id = ${farmId} AND key = ${key}`));
  return l.id as string;
}

/**
 * Put the built line on the map and, for a planned split, split the paddock. A split that can't be
 * made (the paddock's outline changed, or the paddocks layer is locked) is kept as the reason, so
 * it can be tried again; the works are still done.
 */
async function finish(farmId: string, userId: string, w: any) {
  const line: Geo = w.geometry;
  const result: Record<string, unknown> = {};
  let featureId: string | null = w.feature_id ?? null;
  if (!featureId) {
    try {
      const target = w.kind === 'fence'
        ? { layerId: await layerId(farmId, 'fences'), assetType: null, properties: w.fence_type ? { fenceType: w.fence_type } : {} }
        : w.kind === 'water_line'
          ? { layerId: await layerId(farmId, ASSETS_LAYER), assetType: 'water_line', properties: {} }
          : { layerId: await layerId(farmId, 'features'), assetType: null, properties: { featureType: 'race' } };
      featureId = (await createFeature(farmId, userId, {
        layerId: target.layerId, kind: 'line', assetType: target.assetType, name: w.name ?? null,
        notes: 'Built from planned works', geometry: line, properties: { ...target.properties, capitalWorksId: w.id },
      })).id;
    } catch (error) {
      if (!(error instanceof MapError)) throw error;
      result.mapError = error.message;
    }
  }
  if (w.splits_pasture_id) {
    try {
      const split = await splitPaddock(farmId, userId, w.splits_pasture_id, line, w.new_paddock_name);
      result.split = split;
    } catch (error) {
      if (!(error instanceof MapError)) throw error;
      result.splitError = error.message;
    }
  }
  await db.execute(sql`
    UPDATE capital_works SET feature_id = ${featureId}, result = ${JSON.stringify(result)}::jsonb, updated_at = now()
    WHERE id = ${w.id}`);
  return result;
}

/**
 * Called when a job is marked done: finish the works it was made for. Each works is claimed once
 * (scheduled → done), so finishing a job twice doesn't split twice.
 */
export async function finishWorksForJob(farmId: string, userId: string, jobId: string) {
  const claimed = rowsOf(await db.execute(sql`
    UPDATE capital_works SET status = 'done', completed_at = now(), updated_at = now()
    WHERE farm_id = ${farmId} AND job_id = ${jobId} AND status = 'scheduled'
    RETURNING id, kind, name, fence_type, splits_pasture_id, new_paddock_name, feature_id, ST_AsGeoJSON(geom, 7)::json AS geometry`));
  const done = [];
  for (const w of claimed) done.push({ id: w.id as string, ...(await finish(farmId, userId, w)) });
  return done;
}

/**
 * Try a planned split again after it couldn't be made when the job was done
 */
export async function retrySplit(farmId: string, userId: string, id: string) {
  const [w] = rowsOf(await db.execute(sql`
    SELECT id, kind, name, status, fence_type, splits_pasture_id, new_paddock_name, feature_id, result, ST_AsGeoJSON(geom, 7)::json AS geometry
    FROM capital_works WHERE id = ${id} AND farm_id = ${farmId}`));
  if (!w) throw new MapError('Planned works not found', 404);
  if (w.status !== 'done' || !w.splits_pasture_id) throw new MapError('There is no split to try again', 409);
  if (w.result?.split) throw new MapError('The paddock has already been split', 409);
  const split = await splitPaddock(farmId, userId, w.splits_pasture_id, w.geometry, w.new_paddock_name);
  const { splitError: _e, ...rest } = w.result ?? {};
  await db.execute(sql`UPDATE capital_works SET result = ${JSON.stringify({ ...rest, split })}::jsonb, updated_at = now() WHERE id = ${id}`);
  return getWorks(farmId, id);
}
