import { z } from 'zod';

// Farm environment plans and freshwater farm plans (build guide C4).
//
// What a plan must contain differs by region and is set by the council's current guidance or the
// national regulations, so it is never written into the code: each region has a template file in
// server/farm-plan-templates, with the documents it was taken from. This file has the shapes those
// templates follow and the freshwater features a farm marks on its map for its plan.

// ----- Freshwater features on the farm map -----
// Drawn on the farm's "Freshwater (farm plan)" layer, each with one of these types. The list follows
// the map contents of the Resource Management (Freshwater Farm Plans) Regulations 2023, reg 11, and
// the map checklist in Environment Canterbury's FEP template.

export const FRESHWATER_LAYER = 'freshwater';

export const FRESHWATER_TYPES = [
  { key: 'stream', label: 'River or stream', mark: 'ST', colour: '#1c7ed6', shapes: ['line', 'polygon'], water: true },
  { key: 'drain', label: 'Open drain', mark: 'DR', colour: '#4dabf7', shapes: ['line'], water: true },
  { key: 'water_race', label: 'Water race or artificial watercourse', mark: 'WR', colour: '#74c0fc', shapes: ['line'], water: true },
  { key: 'tile_drain', label: 'Tile or subsurface drain', mark: 'TD', colour: '#868e96', shapes: ['line'], water: false },
  { key: 'lake_pond', label: 'Lake or pond', mark: 'LP', colour: '#1864ab', shapes: ['polygon', 'point'], water: true },
  { key: 'wetland', label: 'Wetland', mark: 'WL', colour: '#0ca678', shapes: ['polygon', 'point'], water: true },
  { key: 'spring', label: 'Spring', mark: 'SP', colour: '#15aabf', shapes: ['point'], water: true },
  { key: 'csa', label: 'Critical source area', mark: 'CS', colour: '#f08c00', shapes: ['polygon', 'line'], water: false },
  { key: 'erosion', label: 'Erosion-prone area', mark: 'ER', colour: '#c92a2a', shapes: ['polygon'], water: false },
  { key: 'erosion_control', label: 'Erosion control planting or works', mark: 'EC', colour: '#5c940d', shapes: ['polygon', 'line', 'point'], water: false },
  { key: 'riparian_planting', label: 'Riparian planting', mark: 'RP', colour: '#2b8a3e', shapes: ['polygon', 'line'], water: false },
  { key: 'crossing', label: 'Stock crossing', mark: 'X', colour: '#7048e8', shapes: ['point', 'line'], water: false },
  { key: 'stock_holding', label: 'Feed pad, stand-off or stock holding area', mark: 'FP', colour: '#a87d10', shapes: ['polygon', 'point'], water: false },
  { key: 'offal_pit', label: 'Offal pit', mark: 'OP', colour: '#862e9c', shapes: ['point'], water: false },
  { key: 'silage_pit', label: 'Silage pit or stack', mark: 'SI', colour: '#e67700', shapes: ['point', 'polygon'], water: false },
  { key: 'rubbish_pit', label: 'Farm rubbish pit', mark: 'RB', colour: '#495057', shapes: ['point'], water: false },
  { key: 'chemical_store', label: 'Fertiliser, agrichemical or fuel store', mark: 'CH', colour: '#e03131', shapes: ['point', 'polygon'], water: false },
  { key: 'water_take', label: 'Water take or intake', mark: 'WT', colour: '#0b7285', shapes: ['point'], water: false },
  { key: 'drinking_water', label: 'Drinking water supply point', mark: 'DW', colour: '#3bc9db', shapes: ['point'], water: false },
  { key: 'mahinga_kai', label: 'Mahinga kai site', mark: 'MK', colour: '#087f5b', shapes: ['point', 'polygon'], water: false },
  { key: 'indigenous_vegetation', label: 'Indigenous vegetation', mark: 'IV', colour: '#2f9e44', shapes: ['polygon'], water: false },
] as const;

export type FreshwaterType = (typeof FRESHWATER_TYPES)[number]['key'];
export const FRESHWATER_KEYS = FRESHWATER_TYPES.map(t => t.key) as [FreshwaterType, ...FreshwaterType[]];
export const freshwaterType = (key: string | null | undefined) => FRESHWATER_TYPES.find(t => t.key === key) ?? null;
/** Waterbodies: the features stock exclusion is recorded for */
export const isWaterbody = (key: string | null | undefined) => !!freshwaterType(key)?.water;

// Extra details kept with a feature (map_features.properties)
export const STOCK_EXCLUDED = [
  { key: 'yes', label: 'Stock excluded (fenced)' },
  { key: 'partly', label: 'Partly fenced' },
  { key: 'no', label: 'Not fenced' },
] as const;
export const STREAM_FLOW = [
  { key: 'permanent', label: 'Permanent' },
  { key: 'intermittent', label: 'Intermittent' },
  { key: 'ephemeral', label: 'Ephemeral' },
] as const;
export const CROSSING_TYPES = [
  { key: 'bridge', label: 'Bridge' },
  { key: 'culvert', label: 'Culvert' },
  { key: 'ford', label: 'Ford' },
  { key: 'unformed', label: 'Unformed crossing' },
] as const;
export const RISK_LEVELS = [
  { key: 'low', label: 'Low' },
  { key: 'medium', label: 'Medium' },
  { key: 'high', label: 'High' },
] as const;

export const freshwaterProperties = z.object({
  waterType: z.enum(FRESHWATER_KEYS),
  stockExcluded: z.enum(['yes', 'partly', 'no']).nullable().optional(),
  flow: z.enum(['permanent', 'intermittent', 'ephemeral']).nullable().optional(),
  crossingType: z.enum(['bridge', 'culvert', 'ford', 'unformed']).nullable().optional(),
  risk: z.enum(['low', 'medium', 'high']).nullable().optional(),
  plantedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});
export type FreshwaterProperties = z.infer<typeof freshwaterProperties>;

// ----- Where map checklist items come from in Pulse -----
// A template's map item lists the Pulse data that shows it: a freshwater feature type
// ("water:stream"), a farm asset ("asset:bore"), or one of these.
export const MAP_SOURCES = ['paddocks', 'boundary', 'fences', 'units', 'effluent_areas', 'exclusions'] as const;

// ----- Templates -----
const text = z.string().min(1);
export const templateSource = z.object({
  title: text,
  publisher: text,
  url: z.string().url(),
  version: z.string().optional(),     // the version or date shown on the document
  note: z.string().optional(),
});
export const templateTarget = z.object({
  code: text,
  text,
  practices: z.array(z.object({ text, group: z.string().optional() })).default([]),
  evidence: z.array(z.string()).default([]),
});
export const templateArea = z.object({
  key: z.string().regex(/^[a-z0-9_]+$/),
  title: text,
  optional: z.boolean().default(false), // only for some farms (a zone or a sub-region)
  note: z.string().optional(),
  objectives: z.array(text).min(1),
  targets: z.array(templateTarget).min(1),
  suggestedActions: z.array(text).default([]),
  evidence: z.array(z.string()).default([]),    // what an auditor may ask to see
  pulseEvidence: z.array(z.string()).default([]), // which Pulse records to show (see farm-plan domain)
});
export const templateMapItem = z.object({
  key: z.string().regex(/^[a-z0-9_]+$/),
  label: text,
  required: z.boolean().default(false),
  ref: z.string().optional(),          // e.g. "reg 11(1)(d)"
  pulse: z.array(z.string()).default([]),
});
export const farmPlanTemplate = z.object({
  key: z.string().regex(/^[a-z_]+$/),
  region: text,
  council: text,
  councilUrl: z.string().url().optional(),
  title: text,                          // what the plan is called in this region
  kind: z.enum(['regional_fep', 'freshwater_farm_plan']),
  version: text,                        // the template's own version, shown on the export
  checkedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), // when the council's guidance was last read
  status: text,                         // what applies in the region now, in the council's terms
  councilPageRead: z.boolean().default(true),
  notes: z.array(z.string()).default([]),
  sources: z.array(templateSource).min(1),
  property: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]+$/), label: text, ref: z.string().optional() })).min(1),
  maps: z.array(templateMapItem).min(1),
  riskColumns: z.array(z.object({ key: z.string().regex(/^[a-z0-9_]+$/), label: text })).min(1),
  riskGuidance: z.string().optional(),
  areas: z.array(templateArea).default([]),
  actionCategories: z.array(z.object({ key: z.string().regex(/^[a-z_]+$/), label: text, note: z.string().optional() })).default([]),
  actionGuidance: z.string().optional(),
  audit: z.object({
    summary: text,
    grades: z.array(z.object({ grade: text, meaning: text, nextAudit: text })).default([]),
    source: z.string().optional(),
  }).optional(),
  certificationFields: z.array(z.object({ key: z.string(), label: text })).default([]),
});
export type FarmPlanTemplate = z.infer<typeof farmPlanTemplate>;
export type TemplateArea = z.infer<typeof templateArea>;
export type TemplateMapItem = z.infer<typeof templateMapItem>;

/** A region's template file either stands alone or extends the national one with the council's details */
export const regionTemplateFile = farmPlanTemplate.partial().extend({
  extends: z.literal('national').optional(),
  key: z.string().regex(/^[a-z_]+$/),
  region: text,
  council: text,
  status: text,
  checkedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sources: z.array(templateSource).min(1),
});

// ----- A plan's own data -----
export const PLAN_STATUSES = ['draft', 'active', 'archived'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];

export const ACTION_STATES = ['planned', 'in_progress', 'done', 'cancelled'] as const;
