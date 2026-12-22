// Spreading proof (build guide R6): the area a TracMap or C-Dax file says was covered, checked
// against what a fertiliser or effluent record says was spread. The file is read on the phone or
// computer (KML, KMZ, GeoJSON or a zipped shapefile) and its shapes sent here; driven lines are
// widened by the spread width. Areas are worked out in PostGIS on the ground (geography), and a
// record is flagged when more of its planned area was missed than MISSED_FLAG_SHARE, so its
// nutrient figures (L4) can be checked.
import { sql } from 'drizzle-orm';
import { db } from '../db';
import { MapError, rowsOf, type Geo } from './farm-map';

/** Pulse's own line for "missed": more than 2% of the planned area. Not an industry standard. */
export const MISSED_FLAG_SHARE = 0.02;
export const SOURCES = ['tracmap', 'cdax', 'other'] as const;
const MAX_SHAPES = 5000;

export interface ProofInput {
  recordId: string;
  source: typeof SOURCES[number];
  fileName: string;
  shapes: Geo[];
  swathM?: number | null;
}

export interface ProofResult {
  id: string; recordId: string; source: string; fileName: string; swathM: number | null;
  plannedHa: number; coveredHa: number; missedHa: number; outsideHa: number; flagged: boolean; createdAt: string;
  planned: Geo | null; covered: Geo | null; missed: Geo | null;
}

/** Fertiliser and effluent records from the last year that a proof can be checked against */
export async function proofRecords(farmId: string) {
  return rowsOf(await db.execute(sql`
    SELECT r.id, r.type, r.title, r.occurred_at AS "occurredAt", r.area_ha::float AS "areaHa",
           (r.area IS NOT NULL) AS "hasArea", jsonb_array_length(r.pasture_ids) AS paddocks,
           (SELECT json_build_object('missedHa', p.missed_ha::float, 'flagged', p.flagged, 'createdAt', p.created_at)
              FROM spreading_proofs p WHERE p.record_id = r.id ORDER BY p.created_at DESC LIMIT 1) AS "lastProof"
    FROM farm_records r
    WHERE r.farm_id = ${farmId} AND r.deleted_at IS NULL AND r.type IN ('fertiliser', 'effluent')
      AND r.occurred_at > now() - interval '1 year'
    ORDER BY r.occurred_at DESC LIMIT 200`));
}

/** The planned area: the shape drawn on the record, else its paddocks' current boundaries */
function plannedSql(recordId: string) {
  return sql`(
    SELECT COALESCE(
      (SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(r.area::text), 4326)), 3))
         FROM farm_records r WHERE r.id = ${recordId} AND r.area IS NOT NULL),
      (SELECT ST_Multi(ST_Union(b.geom::geometry)) FROM farm_records r
         JOIN paddock_boundaries b ON b.valid_to IS NULL AND b.pasture_id::text IN (SELECT jsonb_array_elements_text(r.pasture_ids))
         WHERE r.id = ${recordId})
    ))`;
}

export async function checkSpreading(farmId: string, userId: string, input: ProofInput): Promise<ProofResult> {
  const [rec] = rowsOf(await db.execute(sql`
    SELECT id, type FROM farm_records WHERE id = ${input.recordId} AND farm_id = ${farmId} AND deleted_at IS NULL`)) as any[];
  if (!rec) throw new MapError('That record was not found', 404);
  if (!['fertiliser', 'effluent'].includes(rec.type)) throw new MapError('Spreading proof is for fertiliser and effluent records');
  if (!SOURCES.includes(input.source)) throw new MapError('Say whether the file is from TracMap, C-Dax or another system');
  const fileName = String(input.fileName ?? '').trim().slice(0, 255) || 'spreading file';
  const shapes = Array.isArray(input.shapes) ? input.shapes : [];
  if (shapes.length > MAX_SHAPES) throw new MapError(`The file has more than ${MAX_SHAPES.toLocaleString()} shapes`);
  const areas = shapes.filter(g => g && (g.type === 'Polygon' || g.type === 'MultiPolygon'));
  const lines = shapes.filter(g => g && (g.type === 'LineString' || g.type === 'MultiLineString'));
  const swathM = input.swathM == null || input.swathM === ('' as any) ? null : Number(input.swathM);
  if (lines.length && (swathM === null || !Number.isFinite(swathM) || swathM <= 0 || swathM > 60)) {
    throw new MapError('The file has driven lines: give the spread width in metres (up to 60) so they can be turned into an area');
  }
  if (!areas.length && !lines.length) throw new MapError('The file has no areas or driven lines');

  const parts = [
    ...areas.map(g => sql`ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(g)}), 4326)), 3)`),
    ...lines.map(g => sql`ST_Buffer(ST_SetSRID(ST_GeomFromGeoJSON(${JSON.stringify(g)}), 4326)::geography, ${swathM! / 2}, 'endcap=flat join=round')::geometry`),
  ];
  const [r] = rowsOf(await db.execute(sql`
    WITH planned AS (SELECT ${plannedSql(input.recordId)} AS g),
         covered AS (SELECT ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_Union(ARRAY[${sql.join(parts, sql`, `)}])), 3)) AS g)
    SELECT ST_AsGeoJSON(covered.g, 7) AS covered,
           ST_AsGeoJSON(planned.g, 7) AS planned,
           ST_AsGeoJSON(ST_Difference(planned.g, covered.g), 7) AS missed,
           COALESCE(ST_Area(planned.g::geography), 0) / 10000 AS planned_ha,
           COALESCE(ST_Area(ST_Intersection(planned.g, covered.g)::geography), 0) / 10000 AS covered_ha,
           COALESCE(ST_Area(ST_Difference(planned.g, covered.g)::geography), 0) / 10000 AS missed_ha,
           COALESCE(ST_Area(ST_Difference(covered.g, planned.g)::geography), 0) / 10000 AS outside_ha
    FROM planned, covered`)) as any[];
  if (!r?.planned) throw new MapError("The record has no area to check against: draw the spread area on it, or give it paddocks that are mapped");
  const plannedHa = Number(r.planned_ha), coveredHa = Number(r.covered_ha), missedHa = Number(r.missed_ha), outsideHa = Number(r.outside_ha);
  if (coveredHa === 0 && outsideHa > 0) throw new MapError("None of the file's area is on the record's paddocks. Check it's the right file and record.");
  const flagged = plannedHa > 0 && missedHa / plannedHa > MISSED_FLAG_SHARE;

  const [saved] = rowsOf(await db.execute(sql`
    INSERT INTO spreading_proofs (farm_id, record_id, source, file_name, swath_m, covered, planned_ha, covered_ha, missed_ha, outside_ha, flagged, created_by)
    VALUES (${farmId}, ${input.recordId}, ${input.source}, ${fileName}, ${lines.length ? swathM : null}, ${r.covered}::jsonb,
            ${plannedHa}, ${coveredHa}, ${missedHa}, ${outsideHa}, ${flagged}, ${userId})
    RETURNING id, created_at AS "createdAt"`)) as any[];
  // The record carries the latest result, so its nutrient figures can say the spreading was patchy
  await db.execute(sql`
    UPDATE farm_records SET details = details || jsonb_build_object('spreadingProof', jsonb_build_object(
      'proofId', ${saved.id}::text, 'missedHa', round(${missedHa}::numeric, 2), 'plannedHa', round(${plannedHa}::numeric, 2), 'flagged', ${flagged}::boolean)),
      updated_at = now()
    WHERE id = ${input.recordId}`);

  return {
    id: saved.id, recordId: input.recordId, source: input.source, fileName, swathM: lines.length ? swathM : null,
    plannedHa, coveredHa, missedHa, outsideHa, flagged, createdAt: saved.createdAt,
    planned: JSON.parse(r.planned), covered: r.covered ? JSON.parse(r.covered) : null, missed: r.missed ? JSON.parse(r.missed) : null,
  };
}

/** A record's proofs, newest first, each with the shapes to draw */
export async function recordProofs(farmId: string, recordId: string): Promise<ProofResult[]> {
  const rows = rowsOf(await db.execute(sql`
    WITH planned AS (SELECT ${plannedSql(recordId)} AS g)
    SELECT p.id, p.record_id AS "recordId", p.source, p.file_name AS "fileName", p.swath_m::float AS "swathM",
           p.planned_ha::float AS "plannedHa", p.covered_ha::float AS "coveredHa", p.missed_ha::float AS "missedHa",
           p.outside_ha::float AS "outsideHa", p.flagged, p.created_at AS "createdAt", p.covered,
           ST_AsGeoJSON(planned.g, 7) AS planned,
           ST_AsGeoJSON(ST_Difference(planned.g, ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(p.covered::text), 4326))), 7) AS missed
    FROM spreading_proofs p, planned
    WHERE p.farm_id = ${farmId} AND p.record_id = ${recordId}
    ORDER BY p.created_at DESC LIMIT 20`)) as any[];
  return rows.map(r => ({ ...r, planned: r.planned ? JSON.parse(r.planned) : null, missed: r.missed ? JSON.parse(r.missed) : null }));
}
