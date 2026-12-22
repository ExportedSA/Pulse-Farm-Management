// A simulated Stride (build guide X1): runs a milking against a farm's snapshot the way Stride does in
// the shed, so the shed loop can be tried before the real test bench. Each cow in the herd walks onto a
// bail (EID read, an alert when the snapshot lists her, her feed), then out through the drafting gate
// (EID read, then the lane Pulse's draft list gives her, or Stride's default lane).
//
// planMilking only works out the events. runSimulatedStride connects to Pulse's shed link with a link
// token exactly as Stride does (docs/shed-link-protocol.md) and sends them; the Shed page's "Run a
// simulated milking" stores them straight away for a simulated gateway.
import crypto from 'crypto';
import WebSocket from 'ws';
import type { ShedSnapshot } from '../domain/shed';

export type SimEvent = {
  id: string; kind: 'eid' | 'draft' | 'feed'; at: string; eid: string | null;
  reader?: string; lane?: 'LEFT' | 'RIGHT' | 'STRAIGHT'; source?: 'pulse' | 'default'; reason?: string | null;
  bail?: number; targetGrams?: number; actualGrams?: number;
};

export type SimMilking = {
  events: SimEvent[];
  /** Alerts raised at the bail from the snapshot, as Stride shows them */
  alerts: { eid: string; cowNumber: string | null; bail: number; message: string }[];
  drafts: { eid: string; cowNumber: string | null; lane: string; source: 'pulse' | 'default'; reason: string | null }[];
  milked: { eid: string; cowNumber: string | null; bail: number }[];
};

export function planMilking(snapshot: Pick<ShedSnapshot, 'herd' | 'draft' | 'feed' | 'bailAlerts'>,
  opts: { bails?: number; start?: Date; secondsPerCow?: number; defaultLane?: 'LEFT' | 'RIGHT' | 'STRAIGHT' } = {}): SimMilking {
  const bails = Math.max(1, opts.bails ?? 2);
  const start = (opts.start ?? new Date()).getTime();
  const step = (opts.secondsPerCow ?? 20) * 1000;
  const lane = opts.defaultLane ?? 'STRAIGHT';
  const result: SimMilking = { events: [], alerts: [], drafts: [], milked: [] };
  const id = () => `sim-${crypto.randomUUID()}`;
  const cows = [...snapshot.herd].sort((a, b) => (a.cowNumber ?? a.eid).localeCompare(b.cowNumber ?? b.eid, undefined, { numeric: true }));
  cows.forEach((cow, i) => {
    const bail = (i % bails) + 1;
    const onBail = new Date(start + i * step);
    const atGate = new Date(start + i * step + step / 2);
    result.events.push({ id: id(), kind: 'eid', at: onBail.toISOString(), eid: cow.eid, reader: `bail${bail}`, bail });
    result.milked.push({ eid: cow.eid, cowNumber: cow.cowNumber, bail });
    const alert = snapshot.bailAlerts?.find(a => a.eid === cow.eid);
    if (alert) result.alerts.push({ eid: cow.eid, cowNumber: cow.cowNumber, bail, message: alert.message });
    const feed = snapshot.feed.find(f => f.eid === cow.eid);
    if (feed) {
      result.events.push({ id: id(), kind: 'feed', at: new Date(onBail.getTime() + 5000).toISOString(), eid: cow.eid, bail,
        targetGrams: feed.gramsPerVisit, actualGrams: feed.gramsPerVisit });
    }
    result.events.push({ id: id(), kind: 'eid', at: atGate.toISOString(), eid: cow.eid, reader: 'gate' });
    const draft = snapshot.draft.find(d => d.eid === cow.eid);
    const drafted = draft
      ? { lane: draft.lane, source: 'pulse' as const, reason: draft.reason }
      : { lane, source: 'default' as const, reason: null };
    result.events.push({ id: id(), kind: 'draft', at: new Date(atGate.getTime() + 1000).toISOString(), eid: cow.eid, ...drafted });
    result.drafts.push({ eid: cow.eid, cowNumber: cow.cowNumber, ...drafted });
  });
  return result;
}

/**
 * Connects to Pulse as Stride, takes the farm's snapshot, runs one milking and sends its events.
 * Resolves with the plan and the bail alerts Pulse sent back.
 */
export async function runSimulatedStride(url: string, linkToken: string, opts: { bails?: number; timeoutMs?: number } = {}) {
  const ws = new WebSocket(`${url.replace(/\/$/, '')}/ws/shed`, { headers: { Authorization: `Bearer ${linkToken}` } });
  const messages: any[] = [];
  ws.on('message', data => { try { messages.push(JSON.parse(data.toString())); } catch { /* not JSON */ } });
  const closed = new Promise<number>(resolve => ws.on('close', code => resolve(code)));
  const deadline = Date.now() + (opts.timeoutMs ?? 20_000);
  const waitFor = async (test: (m: any) => boolean, what: string) => {
    while (Date.now() < deadline) {
      const found = messages.find(test);
      if (found) return found;
      const code = await Promise.race([closed, new Promise<null>(r => setTimeout(() => r(null), 50))]);
      if (code !== null) throw new Error(`Pulse closed the link (${code}) before ${what}`);
    }
    throw new Error(`No ${what} from Pulse in time`);
  };
  try {
    await waitFor(m => m.type === 'welcome', 'welcome');
    const snapshot = await waitFor(m => m.type === 'snapshot', 'snapshot') as ShedSnapshot;
    ws.send(JSON.stringify({ type: 'hello', app: 'stride-sim', version: 'sim', snapshotVersion: snapshot.version, remoteControl: false }));
    const plan = planMilking(snapshot, { bails: opts.bails });
    const acked = new Set<string>();
    for (let i = 0; i < plan.events.length; i += 200) {
      const batch = plan.events.slice(i, i + 200);
      ws.send(JSON.stringify({ type: 'events', events: batch }));
      await waitFor(m => m.type === 'events_ack' && batch.every(e => m.ids.includes(e.id)), 'events_ack');
      batch.forEach(e => acked.add(e.id));
    }
    // Pulse sends its alerts straight after the acknowledgement
    await new Promise(r => setTimeout(r, 200));
    return { snapshot, plan, acked: acked.size, pulseAlerts: messages.filter(m => m.type === 'bail_alert') };
  } finally {
    ws.close();
  }
}
