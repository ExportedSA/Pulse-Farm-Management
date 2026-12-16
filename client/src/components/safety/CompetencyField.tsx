import { useQuery } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { Label } from "@/components/ui/label";
import { COMPETENCIES_KEY, safetyApi, type Competency, type CompetencyGap } from "@/lib/safety-people";

const selectClass = "h-9 w-full rounded-md border bg-background px-2 text-sm";

/**
 * "Competency needed" on a job, and a warning while the people picked don't hold a current one
 * (the job's own competency, or one the farm ties to its category, such as spraying). It warns;
 * the job can still be given to them.
 */
export function CompetencyField({ value, onChange, category, assignedTo, id = "job-competency" }: {
  value: string | null | undefined;
  onChange: (id: string | null) => void;
  category?: string | null;
  assignedTo: string[];
  id?: string;
}) {
  const { data: competencies = [] } = useQuery({
    queryKey: COMPETENCIES_KEY,
    queryFn: () => safetyApi<Competency[]>("/api/safety/competencies"),
    staleTime: 60_000,
  });
  const { data: check } = useQuery({
    queryKey: ["/api/safety/competencies/check", value ?? null, category ?? null, [...assignedTo].sort().join(",")],
    queryFn: () => safetyApi<{ needed: { id: string; name: string }[]; gaps: CompetencyGap[] }>("/api/safety/competencies/check", {
      method: "POST", json: { userIds: assignedTo, requiredCompetencyId: value || null, category: category || null },
    }),
    enabled: assignedTo.length > 0 && competencies.length > 0,
  });
  const byCategory = (check?.needed ?? []).filter(c => c.id !== value);

  return (
    <div className="space-y-1">
      <Label htmlFor={id}>Competency needed</Label>
      <select id={id} className={selectClass} value={value ?? ""} onChange={e => onChange(e.target.value || null)}>
        <option value="">None</option>
        {competencies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
      {byCategory.length > 0 && (
        <p className="text-xs text-muted-foreground">This kind of job also needs: {byCategory.map(c => c.name).join(", ")}</p>
      )}
      {competencies.length === 0 && (
        <p className="text-xs text-muted-foreground">The farm's competency list is under Health &amp; safety, Training.</p>
      )}
      {(check?.gaps.length ?? 0) > 0 && (
        <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900 space-y-0.5">
          {check!.gaps.map(g => (
            <p key={`${g.userId}:${g.competencyName}`} className="flex items-start gap-1.5">
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />{g.message}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
