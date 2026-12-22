// Land and pasture (build guide L1-L6): what the farmer enters, shared by the server and the app.
// Nothing here is an assumed growth rate, intake or target: every number the reports use is
// either worked out from the farm's records or entered by the farmer.
import { z } from "zod";

const cover = z.number().int().min(0, "A cover can't be below 0").max(10000, "Covers are in kg DM/ha, up to 10,000");

/** The farmer's wedge targets (farms.settings.pasture) */
export const pastureTargets = z.object({
  preGrazingTarget: cover,
  residualTarget: cover,
  rotationDays: z.number().int().min(1, "A rotation is at least 1 day").max(365, "A rotation is at most 365 days"),
}).refine(t => t.preGrazingTarget > t.residualTarget, { message: "The pre-grazing target must be above the residual", path: ["preGrazingTarget"] });
export type PastureTargets = z.infer<typeof pastureTargets>;

/** A mob stay's covers, entered when the mob goes in (pre) and comes out (post) */
export const stayCovers = z.object({
  preGrazingCover: cover.nullable().optional(),
  postGrazingCover: cover.nullable().optional(),
});

export const CROP_KINDS = ["crop", "regrass"] as const;
export const CROP_STATUSES = ["planned", "sown", "harvested", "finished", "cancelled"] as const;
export const CROP_STATUS_LABELS: Record<(typeof CROP_STATUSES)[number], string> = {
  planned: "Planned", sown: "Sown", harvested: "Harvested", finished: "Back in the rotation", cancelled: "Cancelled",
};
export const HARVEST_UNITS = ["bales", "t DM"] as const;
// Kinds of job that go with a crop
export const CROP_JOB_KINDS = ["spray", "fertiliser", "cultivation", "sowing", "harvest", "other"] as const;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Give dates as YYYY-MM-DD");

export const cropInput = z.object({
  pastureId: z.string().uuid(),
  kind: z.enum(CROP_KINDS).default("crop"),
  crop: z.string().trim().min(1, "Say what's being sown").max(120),
  cultivar: z.string().trim().max(120).nullable().optional(),
  plannedSowing: day.nullable().optional(),
  seedRateKgHa: z.number().positive("The seed rate must be above 0").max(1000).nullable().optional(),
  cultivation: z.string().trim().max(200).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

export const harvestInput = z.object({
  harvestedOn: day,
  amount: z.number().positive("Enter how much was harvested"),
  unit: z.enum(HARVEST_UNITS),
  kgDmPerBale: z.number().positive().max(2000).nullable().optional(),
  notes: z.string().trim().max(2000).nullable().optional(),
});

// Common soil test names, as NZ labs report them, offered as suggestions. Any test the lab reports
// can be entered with its own name and unit.
export const SOIL_TEST_SUGGESTIONS = [
  "Olsen P", "pH", "Potassium (QT K)", "Sulphate sulphur", "Organic sulphur", "Calcium (QT Ca)",
  "Magnesium (QT Mg)", "Sodium (QT Na)", "Anaerobically mineralisable N", "Organic matter", "CEC",
];

export const soilResult = z.object({
  test: z.string().trim().min(1).max(80),
  value: z.number().finite(),
  unit: z.string().trim().max(30).nullable().optional(),
});

export const soilTestInput = z.object({
  pastureIds: z.array(z.string().uuid()).min(1, "Pick the paddocks the sample covers"),
  sampledOn: day,
  lab: z.string().trim().max(120).nullable().optional(),
  labRef: z.string().trim().max(120).nullable().optional(),
  depthMm: z.number().int().positive().max(1000).nullable().optional(),
  results: z.array(soilResult).min(1, "Enter at least one result"),
  notes: z.string().trim().max(2000).nullable().optional(),
});

/** Feed budget inputs (farms.settings.feedBudget): all entered by the farmer */
export const feedBudgetSettings = z.object({
  // kg DM per head per day, by stock class
  intakes: z.record(z.string(), z.number().min(0).max(40)).default({}),
  // kg DM per unit (t, kg, bales, m³) for each supplement on hand, keyed "product|unit"
  supplementDm: z.record(z.string(), z.number().min(0).max(2000)).default({}),
});

export const feedBudgetRequest = z.object({
  start: day,
  weeks: z.number().int().min(1).max(26).default(8),
  // kg DM/ha/day for each week; a missing week uses the latest measured growth (L1)
  growth: z.array(z.number().min(0).max(300).nullable()).max(26).default([]),
  // kg DM of supplement planned to be fed each week
  supplementFed: z.array(z.number().min(0).max(10_000_000).nullable()).max(26).default([]),
});
