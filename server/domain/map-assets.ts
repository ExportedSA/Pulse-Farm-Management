import { sql } from 'drizzle-orm';
import { db } from '../db';
import { MapError, rowsOf, isoUtc } from './farm-map';
import { attachmentsFor, toApiAttachment } from './attachments';
import { assetType as assetTypeOf } from '@shared/map-assets';

// Farm assets on the map (build guide M1): troughs, gates, bores, water lines and the rest are map
// features with an asset type; machines (equipment) can be put on the map too. Tapping one shows
// its maintenance, its chat channel and its jobs, and a job made from it is pinned where it is.

const JOB_STATUS: Record<string, string> = { open: 'pending', in_progress: 'in-progress', completed: 'completed', cancelled: 'cancelled', blocked: 'blocked' };

const day = (v: unknown) => (v == null ? null : String(v instanceof Date ? v.toISOString() : v).slice(0, 10));

/**
 * One point for where an asset is: the point itself, the middle of a line, or a point inside an area
 */
const pointOf = (geom: ReturnType<typeof sql>) => sql`(CASE
  WHEN GeometryType(${geom}::geometry) IN ('LINESTRING') THEN ST_LineInterpolatePoint(${geom}::geometry, 0.5)
  WHEN GeometryType(${geom}::geometry) IN ('POINT') THEN ${geom}::geometry
  ELSE ST_PointOnSurface(${geom}::geometry) END)`;

async function linkedJobs(column: 'map_feature_id' | 'equipment_id', id: string, farmId: string) {
  return rowsOf(await db.execute(sql`
    SELECT j.id, j.title, j.status, j.priority, j.start_date AS "startDate", j.completed_at AS "completedAt",
           j.completion_note AS "completionNote", u.name AS "completedByName"
    FROM jobs j LEFT JOIN users u ON u.id = j.completed_by_id
    WHERE j.farm_id = ${farmId} AND ${sql.identifier(column)} = ${id}
    ORDER BY COALESCE(j.completed_at, j.created_at) DESC
    LIMIT 100`)).map(j => ({
      id: j.id, title: j.title, status: JOB_STATUS[j.status] ?? j.status, priority: j.priority ?? 'medium',
      startDate: day(j.startDate), completedAt: isoUtc(j.completedAt), completionNote: j.completionNote, completedByName: j.completedByName,
    }));
}

async function channelFor(contextType: 'asset' | 'equipment', id: string, farmId: string): Promise<string | null> {
  const [row] = rowsOf(await db.execute(sql`
    SELECT id FROM chat_channels WHERE farm_id = ${farmId} AND context_type = ${contextType} AND context_id = ${id} LIMIT 1`));
  return row?.id ?? null;
}

/**
 * A farm asset on this farm (not deleted), with one point for where it is
 */
export async function getAsset(farmId: string, id: string) {
  const [a] = rowsOf(await db.execute(sql`
    SELECT f.id, f.asset_type AS "assetType", f.kind, f.name, f.notes, f.layer_id AS "layerId", f.version,
           ST_AsGeoJSON(f.geom, 7)::json AS geometry,
           ST_Y(${pointOf(sql`f.geom`)})::float AS lat, ST_X(${pointOf(sql`f.geom`)})::float AS lng
    FROM map_features f
    WHERE f.id = ${id} AND f.farm_id = ${farmId} AND f.deleted_at IS NULL AND f.asset_type IS NOT NULL`));
  return a ?? null;
}

/**
 * What the asset panel shows: the asset, its photos, its jobs (done ones are its maintenance
 * history) and its chat channel, if one has been started
 */
export async function assetDetail(farmId: string, id: string) {
  const asset = await getAsset(farmId, id);
  if (!asset) throw new MapError('Asset not found', 404);
  const photos = ((await attachmentsFor('map_asset', [id])).get(id) ?? []).map(toApiAttachment);
  const jobs = await linkedJobs('map_feature_id', id, farmId);
  return {
    ...asset,
    label: assetTypeOf(asset.assetType)?.label ?? asset.assetType,
    photos,
    jobs: jobs.filter(j => j.status !== 'completed' && j.status !== 'cancelled'),
    maintenance: jobs.filter(j => j.status === 'completed'),
    channelId: await channelFor('asset', id, farmId),
  };
}

/**
 * What the machine panel shows: where it is, its service history and plans, its jobs and its chat
 */
export async function equipmentDetail(farmId: string, id: string) {
  const [e] = rowsOf(await db.execute(sql`
    SELECT id, name, type, status, model, manufacturer, location, latitude::float AS lat, longitude::float AS lng,
           located_at AS "locatedAt", last_service_date AS "lastServiceDate", next_service_due AS "nextServiceDue"
    FROM equipment WHERE id = ${id} AND farm_id = ${farmId} AND is_active`));
  if (!e) throw new MapError('Machine not found', 404);
  const service = rowsOf(await db.execute(sql`
    SELECT id, service_date AS "serviceDate", service_type AS "serviceType", description, performed_by AS "performedBy"
    FROM equipment_service_history WHERE equipment_id = ${id} AND farm_id = ${farmId}
    ORDER BY service_date DESC LIMIT 50`)).map(s => ({ ...s, serviceDate: day(s.serviceDate) }));
  const plans = rowsOf(await db.execute(sql`
    SELECT id, maintenance_type AS "maintenanceType", frequency, next_due AS "nextDue"
    FROM equipment_maintenance_schedules WHERE equipment_id = ${id} AND farm_id = ${farmId} AND is_active
    ORDER BY next_due`)).map(p => ({ ...p, nextDue: day(p.nextDue) }));
  const jobs = await linkedJobs('equipment_id', id, farmId);
  return {
    ...e,
    locatedAt: isoUtc(e.locatedAt),
    lastServiceDate: day(e.lastServiceDate),
    nextServiceDue: day(e.nextServiceDue),
    service,
    plans,
    jobs: jobs.filter(j => j.status !== 'completed' && j.status !== 'cancelled'),
    doneJobs: jobs.filter(j => j.status === 'completed'),
    channelId: await channelFor('equipment', id, farmId),
  };
}

/**
 * Put a machine on the map, move it, or take it off (null)
 */
export async function setEquipmentLocation(farmId: string, id: string, at: { lat: number; lng: number } | null) {
  const [row] = rowsOf(await db.execute(sql`
    UPDATE equipment SET latitude = ${at?.lat ?? null}, longitude = ${at?.lng ?? null},
           located_at = ${at ? sql`now()` : null}, updated_at = now()
    WHERE id = ${id} AND farm_id = ${farmId} AND is_active
    RETURNING id`));
  if (!row) throw new MapError('Machine not found', 404);
}

/**
 * The paddock whose current boundary a point is in, if any
 */
async function paddockAt(farmId: string, lat: number, lng: number): Promise<string | null> {
  const [row] = rowsOf(await db.execute(sql`
    SELECT b.pasture_id AS id FROM paddock_boundaries b JOIN pastures p ON p.id = b.pasture_id AND p.deleted_at IS NULL
    WHERE b.farm_id = ${farmId} AND b.valid_to IS NULL
      AND ST_Covers(b.geom, ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography)
    LIMIT 1`));
  return row?.id ?? null;
}

/**
 * Where a job made from an asset or a machine goes: pinned at it, in the paddock it is in, and
 * named after it. Both must be on this farm.
 */
export async function jobTarget(farmId: string, input: { mapFeatureId?: string | null; equipmentId?: string | null }) {
  let pin: { lat: number; lng: number } | null = null;
  let name: string | null = null;
  if (input.mapFeatureId) {
    const asset = await getAsset(farmId, input.mapFeatureId);
    if (!asset) throw new MapError('That asset is not on this farm', 400);
    pin = { lat: asset.lat, lng: asset.lng };
    name = asset.name || assetTypeOf(asset.assetType)?.label || null;
  }
  if (input.equipmentId) {
    const [e] = rowsOf(await db.execute(sql`
      SELECT name, latitude::float AS lat, longitude::float AS lng FROM equipment
      WHERE id = ${input.equipmentId} AND farm_id = ${farmId} AND is_active`));
    if (!e) throw new MapError('That machine is not on this farm', 400);
    if (!pin && e.lat != null && e.lng != null) pin = { lat: e.lat, lng: e.lng };
    name = name ?? e.name;
  }
  const pastureId = pin ? await paddockAt(farmId, pin.lat, pin.lng) : null;
  return { pin, name, pastureId };
}
