// Where the farm's draft list sends a tag right now: the same snapshot Stride is sent (server/domain/shed.ts),
// so the preview and the gate always agree. Inside a farm's request.
import { DraftDirection } from "../types/hardware";
import { compileSnapshotHere } from "../domain/shed";

export type DraftRulePreview = {
  eid: string;
  cowNumber: string | null;
  direction: DraftDirection;
  reasons: string[];
  bailAlert: string | null;
  score: number;
};

export async function previewDraftForEid(eid: string): Promise<DraftRulePreview> {
  const snapshot = await compileSnapshotHere();
  const cow = snapshot.herd.find(c => c.eid === eid);
  const draft = snapshot.draft.find(d => d.eid === eid);
  const alert = snapshot.bailAlerts.find(a => a.eid === eid);
  const reasons = !cow
    ? ["No current animal on this farm has this tag"]
    : draft ? [draft.reason] : ["No Pulse draft rule matches: Stride's own rules or its default lane"];
  return {
    eid,
    cowNumber: cow?.cowNumber ?? null,
    direction: draft ? (draft.lane.toLowerCase() as DraftDirection) : "straight",
    reasons,
    bailAlert: alert?.message ?? null,
    score: draft ? 1 : 0,
  };
}
