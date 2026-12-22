// What a feature on the "Freshwater (farm plan)" map layer is, and the details a farm plan asks
// about it: stock exclusion and flow for waterways, crossing type, risk, planting date (build guide C4).
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import {
  CROSSING_TYPES, FRESHWATER_TYPES, RISK_LEVELS, STOCK_EXCLUDED, STREAM_FLOW, freshwaterType, type FreshwaterProperties,
} from "@shared/farm-plan";

export type FreshwaterValue = FreshwaterProperties;

/** The types that can be drawn with this shape (a circle counts as an area) */
export function freshwaterChoices(kind: string) {
  const shape = kind === "circle" ? "polygon" : kind;
  return FRESHWATER_TYPES.filter(t => (t.shapes as readonly string[]).includes(shape));
}

/** Keeps only the details that apply to the chosen type */
export function cleanFreshwater(v: FreshwaterValue): FreshwaterValue {
  const t = freshwaterType(v.waterType);
  const out: FreshwaterValue = { waterType: v.waterType };
  if (t?.water) out.stockExcluded = v.stockExcluded ?? null;
  if (v.waterType === "stream" || v.waterType === "drain" || v.waterType === "water_race") out.flow = v.flow ?? null;
  if (v.waterType === "crossing") out.crossingType = v.crossingType ?? null;
  if (v.waterType === "csa" || v.waterType === "erosion") out.risk = v.risk ?? null;
  if (v.waterType === "riparian_planting" || v.waterType === "erosion_control") out.plantedOn = v.plantedOn || null;
  return out;
}

const select = "h-9 w-full rounded-md border bg-background px-2 text-sm";

export function FreshwaterFields({ kind, value, onChange, disabled, idPrefix = "fw" }: {
  kind: string; value: FreshwaterValue; onChange: (v: FreshwaterValue) => void; disabled?: boolean; idPrefix?: string;
}) {
  const choices = freshwaterChoices(kind);
  const t = freshwaterType(value.waterType);
  const set = (patch: Partial<FreshwaterValue>) => onChange({ ...value, ...patch });
  const opt = (list: readonly { key: string; label: string }[], current: string | null | undefined, key: keyof FreshwaterValue, label: string) => (
    <div className="space-y-1">
      <Label htmlFor={`${idPrefix}-${key}`}>{label}</Label>
      <select id={`${idPrefix}-${key}`} className={select} disabled={disabled} value={current ?? ""} onChange={e => set({ [key]: e.target.value || null } as any)}>
        <option value="">Not recorded</option>
        {list.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
      </select>
    </div>
  );
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <Label htmlFor={`${idPrefix}-type`}>What is it?</Label>
        <select id={`${idPrefix}-type`} className={select} disabled={disabled} value={value.waterType} onChange={e => set({ waterType: e.target.value as any })}>
          {choices.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
          {!choices.some(c => c.key === value.waterType) && t && <option value={t.key}>{t.label}</option>}
        </select>
      </div>
      {t?.water && opt(STOCK_EXCLUDED, value.stockExcluded, "stockExcluded", "Stock kept out?")}
      {(value.waterType === "stream" || value.waterType === "drain" || value.waterType === "water_race") && opt(STREAM_FLOW, value.flow, "flow", "Flow")}
      {value.waterType === "crossing" && opt(CROSSING_TYPES, value.crossingType, "crossingType", "Crossing type")}
      {(value.waterType === "csa" || value.waterType === "erosion") && opt(RISK_LEVELS, value.risk, "risk", "Risk")}
      {(value.waterType === "riparian_planting" || value.waterType === "erosion_control") && (
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-planted`}>Planted or built on</Label>
          <Input id={`${idPrefix}-planted`} type="date" disabled={disabled} value={value.plantedOn ?? ""} onChange={e => set({ plantedOn: e.target.value || null })} />
        </div>
      )}
    </div>
  );
}
