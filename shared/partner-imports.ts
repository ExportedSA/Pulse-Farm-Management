// Partner export files (build guide R3, R4): records farms already keep elsewhere, brought into
// Pulse from the files those systems let them download, before any live link exists.
//
// Column names: the MINDA ones are those Pulse's existing MINDA animal importer already recognises
// (client/src/pages/csv-import-page.tsx, "Herd Test Results-Date" and so on). They haven't yet been
// checked against a real export, so every column can also be matched by hand on the import screen,
// and the generic names ("Date", "Litres") are only guesses at a match, not a claim about any file.
// Nothing here is Fonterra's or LIC's published format: neither publishes one.

export type ImportKind = "minda-herd-tests" | "minda-matings" | "minda-calvings" | "farm-source-milk";

export interface ImportField {
  key: string;
  label: string;
  required?: boolean;
  kind: "animal" | "date" | "number" | "text";
  /** Column headings this field is matched to automatically (case and spacing ignored) */
  aliases: string[];
  hint?: string;
}

export interface ImportKindDef {
  kind: ImportKind;
  label: string;
  source: "MINDA" | "Farm Source";
  description: string;
  fields: ImportField[];
}

const ANIMAL: ImportField = {
  key: "animal", label: "Cow", required: true, kind: "animal",
  aliases: ["Animal-Management Number", "Management Number", "Visual ID", "VID", "Cow ID", "Animal ID", "AnimalID", "Animal-Animal ID",
    "Animal-Official ID", "Lifetime ID", "LID", "Animal-EID", "EID", "Cow", "Cow Number", "Tag"],
  hint: "Matched to the cow's number, lifetime ID or EID in Pulse",
};

export const IMPORT_KINDS: ImportKindDef[] = [
  {
    kind: "minda-herd-tests", label: "Herd tests", source: "MINDA",
    description: "One row per cow per herd test. Tests already in Pulse for the same cow and date are skipped.",
    fields: [
      ANIMAL,
      { key: "testDate", label: "Test date", required: true, kind: "date", aliases: ["Herd Test Results-Date", "Herd Test Date", "Test Date", "Date"] },
      { key: "milkLitres", label: "Milk (litres)", kind: "number", aliases: ["Herd Test Results-Milk Total (l)", "Milk Total (l)", "Milk (l)", "Litres"] },
      { key: "fatPercent", label: "Fat %", kind: "number", aliases: ["Herd Test Results-Fat (%)", "Fat (%)", "Fat %"] },
      { key: "fatKg", label: "Fat kg", kind: "number", aliases: ["Herd Test Results-Fat (kg)", "Fat (kg)", "Fat kg"] },
      { key: "proteinPercent", label: "Protein %", kind: "number", aliases: ["Herd Test Results-Protein (%)", "Protein (%)", "Protein %"] },
      { key: "proteinKg", label: "Protein kg", kind: "number", aliases: ["Herd Test Results-Protein (kg)", "Protein (kg)", "Protein kg"] },
      { key: "milkSolidsKg", label: "Milksolids kg", kind: "number", aliases: ["Herd Test Results-Milk Solids (kg)", "Milk Solids (kg)", "Milksolids (kg)", "kgMS"] },
      { key: "scc", label: "SCC (000/ml)", kind: "number", aliases: ["Herd Test Results-SCC (000)", "SCC (000)", "SCC"] },
      { key: "assessment", label: "Assessment", kind: "text", aliases: ["Herd Test Results-Assessment", "Assessment"] },
      { key: "abnormalCode", label: "Abnormal code", kind: "text", aliases: ["Herd Test Results-Abnormal Code", "Abnormal Code"] },
      { key: "daysInMilk", label: "Days in milk", kind: "number", aliases: ["Lactation-Days in Milk", "Days in Milk", "DIM"] },
      { key: "lactationNumber", label: "Lactation number", kind: "number", aliases: ["Lactation Number", "Parity"] },
    ],
  },
  {
    kind: "minda-matings", label: "Matings", source: "MINDA",
    description: "One row per mating. Matings already in Pulse for the same cow and date are skipped.",
    fields: [
      ANIMAL,
      { key: "matingDate", label: "Mating date", required: true, kind: "date", aliases: ["Mating-Mating Date", "Mating Date", "Date"] },
      { key: "matingType", label: "Mating type", kind: "text", aliases: ["Mating-Mating Type", "Mating Type"], hint: "AI, bull (natural) or embryo transfer; blank is taken as AI" },
      { key: "sire", label: "Sire", kind: "text", aliases: ["Mating-Sire ID", "Mating Sire", "Sire ID", "Sire"] },
      { key: "heatDate", label: "Heat date", kind: "date", aliases: ["Mating-Heat Date", "Heat Date"] },
      { key: "pregnancy", label: "Pregnancy diagnosis", kind: "text", aliases: ["Mating-Pregnancy Diagnosis", "Pregnancy Diagnosis", "Pregnancy Status", "In Calf"] },
      { key: "dueDate", label: "Expected calving date", kind: "date", aliases: ["Pre-Calving-Expected Calving Date", "Expected Calving Date", "Due Date", "Expected Calving"] },
    ],
  },
  {
    kind: "minda-calvings", label: "Calvings", source: "MINDA",
    description: "One row per calving. Calvings already in Pulse for the same cow and date are skipped.",
    fields: [
      ANIMAL,
      { key: "calvingDate", label: "Calving date", required: true, kind: "date", aliases: ["Animal-Calving Date", "Calving Date", "Calf-Birth Date", "Date"] },
      { key: "calfSex", label: "Calf sex", kind: "text", aliases: ["Calf-Sex", "Calf Sex", "Sex"] },
      { key: "assistance", label: "Assistance", kind: "text", aliases: ["Calf-Assistance Level", "Assistance Level", "Calving Ease"] },
      { key: "calfFate", label: "Calf fate", kind: "text", aliases: ["Calf-Calf Fate", "Calf Fate"] },
      { key: "calfId", label: "Calf ID", kind: "text", aliases: ["Calf-Birth ID", "Calf Birth ID", "Calf ID"] },
      { key: "comments", label: "Comments", kind: "text", aliases: ["Calf-Calving Comments", "Calving Comments", "Comments"] },
    ],
  },
  {
    kind: "farm-source-milk", label: "Milk supply", source: "Farm Source",
    description: "One row per collection day (rows for the same day are added together). A day already brought in from Farm Source is replaced, so the same file can be loaded again.",
    fields: [
      { key: "date", label: "Collection date", required: true, kind: "date", aliases: ["Collection Date", "Pickup Date", "Date"] },
      { key: "litres", label: "Volume (litres)", required: true, kind: "number", aliases: ["Volume (L)", "Volume", "Litres", "Vat Volume"] },
      { key: "milkSolidsKg", label: "Milksolids kg", kind: "number", aliases: ["Milksolids (kg)", "Milk Solids (kg)", "kgMS", "Milksolids"] },
      { key: "fatKg", label: "Fat kg", kind: "number", aliases: ["Fat (kg)", "Fat kg"] },
      { key: "fatPercent", label: "Fat %", kind: "number", aliases: ["Fat (%)", "Fat %"] },
      { key: "proteinKg", label: "Protein kg", kind: "number", aliases: ["Protein (kg)", "Protein kg"] },
      { key: "proteinPercent", label: "Protein %", kind: "number", aliases: ["Protein (%)", "Protein %"] },
      { key: "scc", label: "SCC (000/ml)", kind: "number", aliases: ["SCC (000)", "SCC", "Somatic Cell Count"] },
      { key: "grade", label: "Grade", kind: "text", aliases: ["Grade", "Quality Grade", "Grading"], hint: "Any quality grade or demerit shown for the day" },
      { key: "temperature", label: "Vat temperature (°C)", kind: "number", aliases: ["Temperature", "Vat Temperature", "Temp"] },
    ],
  },
];

export const importKind = (kind: string) => IMPORT_KINDS.find(k => k.kind === kind);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9%]+/g, "");

/** Each field's column, matched by heading; fields with no match are left out */
export function autoMatch(def: ImportKindDef, headings: string[]): Record<string, string> {
  const byNorm = new Map(headings.map(h => [norm(h), h]));
  const used = new Set<string>();
  const out: Record<string, string> = {};
  for (const f of def.fields) {
    for (const alias of f.aliases) {
      const h = byNorm.get(norm(alias));
      if (h && !used.has(h)) { out[f.key] = h; used.add(h); break; }
    }
  }
  return out;
}

/**
 * A date written as NZ files write them (day first: 3/08/2026, 03-08-26), as ISO (2026-08-03), or
 * as a spreadsheet day number. Null when it isn't a real date.
 */
export function parseDate(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (typeof v === "number" && v > 20000 && v < 80000) {
    // Spreadsheet serial day (1900 system): day 25569 is 1970-01-01
    return new Date(Math.round((v - 25569) * 86400000)).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let y: number, m: number, d: number;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
  if (r) { y = +r[1]; m = +r[2]; d = +r[3]; }
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s))) {
    d = +r[1]; m = +r[2]; y = +r[3]; if (y < 100) y += 2000;
  } else if ((r = /^(\d{1,2})[ -]([A-Za-z]{3})[A-Za-z]*[ -](\d{2}|\d{4})$/.exec(s))) {
    const mi = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(r[2].toLowerCase());
    if (mi < 0) return null;
    d = +r[1]; m = mi + 1; y = +r[3]; if (y < 100) y += 2000;
  } else return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

export function parseNumber(v: unknown): number | null {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const s = String(v).replace(/[,\s]/g, "").replace(/%$/, "");
  if (!/^-?\d*\.?\d+$/.test(s)) return null;
  return Number(s);
}

export interface ImportRowResult { row: number; ok: boolean; problems: string[]; animal?: string | null }
export interface ImportReport {
  kind: ImportKind;
  rows: number;
  ready: number;
  skipped: number; // already in Pulse
  problems: ImportRowResult[]; // rows that can't be brought in, first 50
  problemCount: number;
  saved?: number;
}
