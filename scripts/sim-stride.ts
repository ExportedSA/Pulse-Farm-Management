// Runs one simulated milking against Pulse as a farm's Stride (build guide X1).
//   STRIDE_LINK_TOKEN=pst_... npx tsx scripts/sim-stride.ts ws://localhost:4000 [bails]
// The token is the one Pulse issued for the farm's Stride gateway (scripts/hardware-gateway.ts add
// <farm id> --stride). Use a TEST farm: the reads, drafts and feeds it sends are kept as shed records.
import { runSimulatedStride } from '../server/sim/strideSimulator';

const [url, bails] = process.argv.slice(2);
const token = process.env.STRIDE_LINK_TOKEN;
if (!url || !token) {
  console.error('Usage: STRIDE_LINK_TOKEN=pst_... npx tsx scripts/sim-stride.ts <ws://pulse-host> [bails]');
  process.exit(1);
}
runSimulatedStride(url, token, { bails: Number(bails) || 2 }).then(r => {
  console.log(`Milked ${r.plan.milked.length} cows; ${r.acked} events stored by Pulse.`);
  for (const a of r.plan.alerts) console.log(`ALERT at bail ${a.bail}: ${a.message}`);
  for (const a of r.pulseAlerts) console.log(`Pulse: ${a.message}`);
  for (const d of r.plan.drafts.filter(x => x.source === 'pulse')) console.log(`Drafted ${d.cowNumber ?? d.eid} ${d.lane}: ${d.reason}`);
}).catch(err => { console.error(err.message); process.exit(1); });
