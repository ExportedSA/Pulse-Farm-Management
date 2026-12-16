// Health & safety lists shared by the server and the screens (NZ farms, HSWA 2015).

// What kind of hazard it is. Keys are stored on the hazard (farm_hazards.type).
export const HAZARD_CATEGORIES = [
  { key: 'vehicles', label: 'Vehicles (quad bikes, tractors, side-by-sides)' },
  { key: 'machinery', label: 'Machinery and equipment' },
  { key: 'livestock', label: 'Livestock' },
  { key: 'water', label: 'Water (dams, ponds, rivers, troughs)' },
  { key: 'effluent', label: 'Effluent ponds and sumps' },
  { key: 'electrical', label: 'Electrical (overhead lines, electric fences)' },
  { key: 'chemical', label: 'Chemicals and fuel' },
  { key: 'terrain', label: 'Terrain (steep slopes, tomos, holes, banks)' },
  { key: 'confined_space', label: 'Confined spaces (silos, tanks, pits)' },
  { key: 'height', label: 'Working at height' },
  { key: 'infrastructure', label: 'Buildings, fences and structures' },
  { key: 'environmental', label: 'Environmental (flooding, fire, weather)' },
  { key: 'biosecurity', label: 'Biosecurity' },
  { key: 'other', label: 'Other' },
] as const;

export type HazardCategory = (typeof HAZARD_CATEGORIES)[number]['key'];

export const hazardCategoryLabel = (key: string | null | undefined) =>
  HAZARD_CATEGORIES.find(c => c.key === key)?.label ?? (key ? key.replace(/_/g, ' ') : 'Other');

export const HAZARD_STATUSES = [
  { key: 'active', label: 'Active' },
  { key: 'monitoring', label: 'Controlled, monitoring' },
  { key: 'resolved', label: 'Resolved' },
] as const;

export type HazardStatus = (typeof HAZARD_STATUSES)[number]['key'];

// Risk is scored 1 (low) to 5 (highest) by the person assessing it
export const riskColour = (risk: number | null | undefined) =>
  risk == null ? '#868e96' : risk >= 5 ? '#c92a2a' : risk >= 4 ? '#e8590c' : risk >= 3 ? '#f59f00' : '#2f9e44';

// Points of interest on the farm map. `mark` is the short text shown in the map marker.
export const POI_TYPES = [
  { key: 'first_aid', label: 'First aid kit', mark: '+', colour: '#2f9e44' },
  { key: 'aed', label: 'Defibrillator (AED)', mark: 'AED', colour: '#2f9e44' },
  { key: 'fire_extinguisher', label: 'Fire extinguisher', mark: 'FE', colour: '#c92a2a' },
  { key: 'assembly_point', label: 'Emergency assembly point', mark: 'AP', colour: '#2f9e44' },
  { key: 'chemical_store', label: 'Chemical store', mark: 'CH', colour: '#9c36b5' },
  { key: 'fuel_store', label: 'Fuel store', mark: 'FU', colour: '#e8590c' },
  { key: 'power_isolation', label: 'Power isolation switch', mark: 'PW', colour: '#f59f00' },
  { key: 'water_supply', label: 'Water supply or bore', mark: 'W', colour: '#1971c2' },
  { key: 'gate', label: 'Gate', mark: 'G', colour: '#495057' },
  { key: 'bridge', label: 'Bridge or culvert', mark: 'BR', colour: '#495057' },
  { key: 'helicopter', label: 'Helicopter landing site', mark: 'H', colour: '#1971c2' },
  { key: 'shed', label: 'Shed or office', mark: 'SH', colour: '#495057' },
  { key: 'other', label: 'Other', mark: '•', colour: '#495057' },
] as const;

export type PoiType = (typeof POI_TYPES)[number]['key'];

export const poiType = (key: string | null | undefined) => POI_TYPES.find(p => p.key === key) ?? POI_TYPES[POI_TYPES.length - 1];

// The farm's safety documents
export const SAFETY_DOCUMENT_TYPES = [
  { key: 'safety_plan', label: 'Health and safety plan' },
  { key: 'emergency_plan', label: 'Emergency procedures' },
  { key: 'hazard_register', label: 'Hazard register' },
  { key: 'chemical_register', label: 'Chemical register' },
  { key: 'induction', label: 'Induction material' },
  { key: 'risk_assessment', label: 'Risk assessment' },
  { key: 'training', label: 'Training records' },
  { key: 'equipment', label: 'Equipment checks and manuals' },
  { key: 'contractor', label: 'Contractor documents' },
  { key: 'other', label: 'Other' },
] as const;

export const safetyDocumentLabel = (key: string | null | undefined) =>
  SAFETY_DOCUMENT_TYPES.find(t => t.key === key)?.label ?? 'Other';

// ===== Training, competencies and meetings (S1) =====

// Starting examples a farm can add and then edit; the list is the farm's own
export const COMPETENCY_EXAMPLES = [
  { name: 'Quad bike', jobCategories: [] as string[] },
  { name: 'Chainsaw', jobCategories: [] as string[] },
  { name: 'Agrichemicals', jobCategories: ['spray'] },
  { name: 'Tractor', jobCategories: [] as string[] },
] as const;

// Job categories a competency can be needed for (the jobs board's categories, and crop jobs')
export const JOB_CATEGORIES = [
  { key: 'general', label: 'General' },
  { key: 'feeding', label: 'Feeding' },
  { key: 'health', label: 'Health check' },
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'breeding', label: 'Breeding' },
  { key: 'milking', label: 'Milking' },
  { key: 'spray', label: 'Spraying' },
  { key: 'fertiliser', label: 'Fertiliser' },
  { key: 'cropping', label: 'Cropping' },
  { key: 'safety', label: 'Safety' },
] as const;

export const jobCategoryLabel = (key: string | null | undefined) =>
  JOB_CATEGORIES.find(c => c.key === key)?.label ?? (key ? key.replace(/_/g, ' ') : 'General');

// How a person's training for a competency stands on a day. Expiring: within the record's own
// reminder days (30 unless the record says otherwise).
export type TrainingState = 'current' | 'expiring' | 'expired' | 'none';

export function trainingState(expiresOn: string | null | undefined, today: string, reminderDays = 30): Exclude<TrainingState, 'none'> {
  if (!expiresOn) return 'current';
  if (expiresOn < today) return 'expired';
  const soon = new Date(`${today}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + reminderDays);
  return expiresOn <= soon.toISOString().slice(0, 10) ? 'expiring' : 'current';
}

// ===== Emergency plan (S2) =====

export const EMERGENCY_KINDS = [
  { key: 'fire', label: 'Fire' },
  { key: 'flood', label: 'Flood' },
  { key: 'chemical_spill', label: 'Chemical spill' },
  { key: 'effluent_pond', label: 'Effluent pond failure' },
  { key: 'injury', label: 'Injury' },
] as const;

export type EmergencyKind = (typeof EMERGENCY_KINDS)[number]['key'];

export interface EmergencyContact { name: string; role?: string | null; phone: string }
export interface MedicalHelp { name?: string | null; address?: string | null; phone?: string | null; directions?: string | null; hours?: string | null }
export interface EmergencyPlan {
  contacts: EmergencyContact[];
  procedures: Partial<Record<EmergencyKind, string>>;
  medical: MedicalHelp;
  notes: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
}
