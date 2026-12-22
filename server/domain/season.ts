import { db } from '../db';
import { farms, farmRecords, pastures, inputProducts, type FarmRecord } from '@shared/schema';
import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';

// Synthetic nitrogen cap for pastoral land (kg N/ha/year)
export const SYNTHETIC_N_CAP = 190;
// 1 mm of effluent over 1 ha is 10 m³, roughly 10,000 kg
const KG_PER_MM_HA = 10_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * NZ dairy season label for a date, e.g. "2026/27" (seasons start 1 June)
 */
export function seasonOf(date: Date): string {
  const start = date.getMonth() >= 5 ? date.getFullYear() : date.getFullYear() - 1;
  return `${start}/${String((start + 1) % 100).padStart(2, '0')}`;
}

export function seasonRange(season: string): { from: Date; to: Date } {
  const match = /^(\d{4})\/\d{2}$/.exec(season);
  if (!match) throw new Error('Season must look like 2026/27');
  const start = Number(match[1]);
  return { from: new Date(start, 5, 1), to: new Date(start + 1, 5, 1) };
}

export const num = (v: unknown): number | undefined => {
  if (v === '' || v === null || v === undefined) return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

const toTonnes = (amount: number | undefined, unit: unknown): number | undefined => {
  if (amount === undefined) return undefined;
  if (unit === 't') return amount;
  if (unit === 'kg') return amount / 1000;
  return undefined; // bales and m³ have no fixed weight
};

/**
 * Hectares a record covers: its drawn area, else the sum of its paddocks
 */
export function recordHectares(record: FarmRecord, paddockHa: Map<string, number>): number | undefined {
  if (record.areaHa != null) return Number(record.areaHa);
  // The paddock areas saved with the record win over today's (boundaries may have changed since)
  const total = record.pastureIds.reduce((sum, id) => sum + (record.paddockSnapshot?.[id]?.areaHa ?? paddockHa.get(id) ?? 0), 0);
  return total > 0 ? total : undefined;
}

/**
 * Kilograms of product applied: an explicit amount, else rate × area
 */
export function productKg(record: FarmRecord, hectares: number | undefined): number | undefined {
  const d = record.details ?? {};
  const amount = num(d.amountApplied);
  if (amount !== undefined) return d.amountUnit === 't' ? amount * 1000 : amount;
  if (record.type === 'effluent') {
    const depth = num(d.depthMm);
    return depth !== undefined && hectares !== undefined ? depth * KG_PER_MM_HA * hectares : undefined;
  }
  const rate = num(d.rate);
  return rate !== undefined && hectares !== undefined ? rate * hectares : undefined;
}

export async function seasonSummary(farmId: string, season: string) {
  const { from, to } = seasonRange(season);
  return { season, ...(await rangeSummary(farmId, from, to)) };
}

/**
 * The same totals for any period (the audit pack's 12 months, a nitrogen year to 30 June)
 */
export async function rangeSummary(farmId: string, from: Date, to: Date) {

  const [farm] = await db.select({ settings: farms.settings }).from(farms).where(eq(farms.id, farmId));
  const paddocks = await db
    .select({ id: pastures.id, name: pastures.name, area: pastures.area })
    .from(pastures)
    .where(and(eq(pastures.farmId, farmId), isNull(pastures.deletedAt)));
  const paddockHa = new Map(paddocks.map(p => [p.id, Number(p.area ?? 0)]));
  const settingsArea = num(farm?.settings?.effectiveAreaHa);
  const paddockTotal = paddocks.reduce((s, p) => s + Number(p.area ?? 0), 0);
  const effectiveAreaHa = settingsArea ?? (paddockTotal > 0 ? paddockTotal : undefined);

  const records = await db
    .select()
    .from(farmRecords)
    .where(and(
      eq(farmRecords.farmId, farmId),
      isNull(farmRecords.deletedAt),
      gte(farmRecords.occurredAt, from),
      lt(farmRecords.occurredAt, to),
      inArray(farmRecords.type, ['fertiliser', 'effluent', 'feed_in', 'feed_out', 'baleage', 'spray', 'monthly_check']),
    ))
    .orderBy(asc(farmRecords.occurredAt));

  const nutrients = { syntheticN: 0, effluentN: 0, p: 0, k: 0, s: 0 };
  const paddockN = new Map<string, number>();
  let nUnattributed = 0;
  const incomplete: { id: string; title: string; reason: string }[] = [];
  const feedFed = { boughtT: 0, homeGrownT: 0 };
  let boughtInT = 0;
  const onHand = new Map<string, { product: string; unit: string; quantity: number }>();
  const addOnHand = (product: unknown, unit: unknown, qty: number | undefined) => {
    if (!product || !unit || qty === undefined) return;
    const key = `${String(product).trim().toLowerCase()}|${unit}`;
    const row = onHand.get(key) ?? { product: String(product).trim(), unit: String(unit), quantity: 0 };
    row.quantity += qty;
    onHand.set(key, row);
  };
  let sprays = 0;
  let activeWithholding = 0;
  let monthlyChecks = 0;
  const now = Date.now();

  for (const r of records) {
    const d = r.details ?? {};
    switch (r.type) {
      case 'effluent': {
        // Nitrogen only from an analysis entered on the record: never an assumed "typical" one
        const volume = num(d.volumeM3);
        if (volume !== undefined && num(d.nKgPerM3) !== undefined) {
          nutrients.effluentN += volume * num(d.nKgPerM3)!;
          nutrients.p += volume * (num(d.pKgPerM3) ?? 0);
          nutrients.k += volume * (num(d.kKgPerM3) ?? 0);
          break;
        }
        if (num(d.nPercent) === undefined) {
          incomplete.push({ id: r.id, title: r.title, reason: volume === undefined && num(d.depthMm) === undefined
            ? 'needs the volume or depth, and an effluent analysis'
            : "no effluent analysis entered, so its nitrogen is unknown (not estimated)" });
          break;
        }
        const ha = recordHectares(r, paddockHa);
        const kg = productKg(r, ha);
        if (kg === undefined) {
          incomplete.push({ id: r.id, title: r.title, reason: 'needs a depth and paddocks/area, or the amount applied' });
          break;
        }
        nutrients.effluentN += kg * num(d.nPercent)! / 100;
        nutrients.p += kg * (num(d.pPercent) ?? 0) / 100;
        nutrients.k += kg * (num(d.kPercent) ?? 0) / 100;
        break;
      }
      case 'fertiliser': {
        const ha = recordHectares(r, paddockHa);
        const kg = productKg(r, ha);
        const pct = (key: string) => num(d[key]) ?? 0;
        const nPct = pct('nPercent');
        if (kg === undefined) {
          incomplete.push({ id: r.id, title: r.title, reason: 'needs a rate and paddocks/area, or the amount applied' });
          break;
        }
        // A product whose analysis isn't verified: its nutrients are unknown, not zero
        if (d.analysisUnverified) {
          incomplete.push({ id: r.id, title: r.title, reason: "product analysis isn't verified, so its nutrients aren't counted" });
          break;
        }
        // The analysis leaves some nutrients out: the others are counted, these are unknown
        if (Array.isArray(d.nutrientsNotStated) && d.nutrientsNotStated.length) {
          incomplete.push({ id: r.id, title: r.title, reason: `${d.nutrientsNotStated.join(', ')} not stated in the product's analysis, so not counted` });
        }
        const n = kg * nPct / 100;
        nutrients.syntheticN += n;
        // Per hectare on each paddock it went on (NES-F reg 32: the cap applies to each hectare too)
        if (nPct > 0) {
          const rate = num(d.rate) ?? (ha ? kg / ha : undefined);
          if (rate !== undefined && r.pastureIds.length) {
            for (const id of r.pastureIds) paddockN.set(id, (paddockN.get(id) ?? 0) + rate * nPct / 100);
          } else {
            nUnattributed++;
          }
        }
        nutrients.p += kg * pct('pPercent') / 100;
        nutrients.k += kg * pct('kPercent') / 100;
        nutrients.s += kg * pct('sPercent') / 100;
        break;
      }
      case 'feed_in': {
        const t = toTonnes(num(d.quantity), d.unit);
        if (t !== undefined) boughtInT += t;
        addOnHand(d.product, d.unit, num(d.quantity));
        break;
      }
      case 'baleage':
        addOnHand(d.kind ?? 'Baleage', 'bales', num(d.bales));
        break;
      case 'feed_out': {
        const t = toTonnes(num(d.amount), d.unit);
        if (t !== undefined) {
          if (d.source === 'Bought in') feedFed.boughtT += t; else feedFed.homeGrownT += t;
        }
        const amount = num(d.amount);
        addOnHand(d.product, d.unit, amount !== undefined ? -amount : undefined);
        break;
      }
      case 'spray': {
        sprays++;
        const days = num(d.withholdingDays);
        const until = d.withholdingUntil ? new Date(d.withholdingUntil).getTime() : days !== undefined ? r.occurredAt.getTime() + days * DAY_MS : undefined;
        if (d.restrictionUnresolved === true || (until !== undefined && until > now)) activeWithholding++;
        break;
      }
      case 'monthly_check':
        monthlyChecks++;
        break;
    }
  }

  const perHa = (kg: number) => (effectiveAreaHa ? Math.round((kg / effectiveAreaHa) * 10) / 10 : null);
  const fedTotal = feedFed.boughtT + feedFed.homeGrownT;
  const round = (v: number, dp = 1) => Math.round(v * 10 ** dp) / 10 ** dp;

  return {
    from: from.toISOString(),
    to: to.toISOString(),
    effectiveAreaHa: effectiveAreaHa ?? null,
    effectiveAreaSource: settingsArea !== undefined ? 'farm settings' : paddockTotal > 0 ? 'sum of paddocks' : null,
    nitrogen: {
      capKgPerHa: SYNTHETIC_N_CAP,
      syntheticKg: round(nutrients.syntheticN),
      syntheticKgPerHa: perHa(nutrients.syntheticN),
      effluentKg: round(nutrients.effluentN),
      totalKgPerHa: perHa(nutrients.syntheticN + nutrients.effluentN),
      // Synthetic N per hectare on each paddock, highest first; records drawn as an area with no paddock can't be split
      byPaddock: Array.from(paddockN, ([id, kg]) => ({
        pastureId: id,
        name: paddocks.find(p => p.id === id)?.name ?? 'Paddock no longer on the map',
        areaHa: paddockHa.get(id) || null,
        kgPerHa: round(kg),
      })).sort((a, b) => b.kgPerHa - a.kgPerHa),
      notByPaddock: nUnattributed,
    },
    phosphorusKgPerHa: perHa(nutrients.p),
    potassiumKgPerHa: perHa(nutrients.k),
    sulphurKgPerHa: perHa(nutrients.s),
    feed: {
      boughtInT: round(boughtInT),
      importedFedT: round(feedFed.boughtT),
      homeGrownFedT: round(feedFed.homeGrownT),
      homeGrownSupplementPct: fedTotal > 0 ? Math.round((feedFed.homeGrownT / fedTotal) * 100) : null,
    },
    feedOnHand: Array.from(onHand.values())
      .map(row => ({ ...row, quantity: round(row.quantity, 2) }))
      .filter(row => row.quantity !== 0)
      .sort((a, b) => a.product.localeCompare(b.product)),
    spray: { applications: sprays, activeWithholding },
    monthlyChecks,
    incomplete,
  };
}

/**
 * The shared product library plus the farm's own products
 */
export async function listProducts(farmId: string, kind?: string) {
  // The catalogue (verified and the farm's own), without archived products
  const result: any = await db.execute(sql`
    SELECT * FROM input_products
    WHERE (farm_id IS NULL OR farm_id = ${farmId}) AND archived_at IS NULL
      AND (${kind ?? null}::text IS NULL OR kind = ${kind ?? null})
    ORDER BY name`);
  const rows: any[] = result.rows ?? result;
  const pct = (v: string | null) => (v == null ? null : Number(v));
  return rows.map(p => ({
    id: p.id,
    kind: p.kind,
    name: p.supplier ? `${p.name}` : p.name,
    supplier: p.supplier,
    verification: p.verification,
    shared: p.farm_id === null,
    nPercent: pct(p.n_percent), pPercent: pct(p.p_percent), kPercent: pct(p.k_percent),
    sPercent: pct(p.s_percent), mgPercent: pct(p.mg_percent), caPercent: pct(p.ca_percent),
    activeIngredient: p.active_ingredient,
    defaultRate: pct(p.default_rate),
    rateUnit: p.rate_unit,
    withholdingDays: p.withholding_days,
    notes: p.notes,
  }));
}
