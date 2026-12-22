// The weekly farm report (build guide X5): what a week's records add up to, Monday to Sunday on the
// farm's clock. Built every Monday for the week before; shown in the app and emailed to the owners;
// the owner can add a note and send it on. Shared so the page and the email say the same thing.

export interface WeeklyReport {
  farmName: string;
  week: { from: string; to: string };   // Monday and Sunday
  builtAt: string;
  pasture: {
    walks: number;                        // pasture walks in the week
    averageCover: number | null;          // kg DM/ha, the wedge at the week's end
    growth: { day: string; growth: number } | null; // latest measured growth to the week's end (L1)
    feedBudget: { from: string; to: string; state: 'surplus' | 'deficit' | null; balance: number | null }[];
    feedBudgetMissing: string[];          // what the feed budget (L6) still needs
  };
  milk: { days: number; litres: number | null; fat: number | null; protein: number | null; scc: number | null; milkSolidsKg?: number | null };
  stock: { head: number; byClass: { stockClass: string; head: number }[]; arrived: number; left: number };
  treatments: {
    started: number;
    byCondition: { condition: string; count: number }[];
    milkWithholding: { animal: string; clearAt: string }[]; // still withheld at the week's end
    meatWithholding: { animal: string; clearAt: string }[];
  };
  incidents: { occurredAt: string; type: string; severity: string; description: string; status: string }[];
  jobs: {
    done: { title: string; completedAt: string }[];
    overdue: { title: string; dueDate: string; assignedTo: string | null }[];
  };
  compliance: {
    training: { personName: string; course: string; state: 'expiring' | 'expired'; expiresOn: string | null }[];
    contractors: { name: string; reasons: string[] }[]; // approved contractors who can't work now
    openHazards: number;
  };
  nait: { overdue: number; dueSoon: number; items: { animal: string; action: string; dueOn: string | null; overdue: boolean }[] };
  problems: string[];                     // a section that couldn't be worked out, and why
}

export interface WeeklyReportRow {
  id: string;
  weekStartsOn: string;
  report: WeeklyReport;
  note: string | null;
  builtAt: string;
  emailedAt: string | null;
  sends: { to: string; sentAt: string; sentBy: string | null }[];
}

const fmtDay = (d: string) => new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtWhen = (iso: string) => new Date(iso).toLocaleString('en-NZ', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Pacific/Auckland' });
const n0 = (v: number) => Math.round(v).toLocaleString('en-NZ');
const n1 = (v: number) => (Math.round(v * 10) / 10).toLocaleString('en-NZ');

export const weekTitle = (r: WeeklyReport) => `${r.farmName}: week of ${fmtDay(r.week.from)} to ${fmtDay(r.week.to)}`;

/** The report as headed sections of plain lines, for the page, the email and its text version */
export function reportSections(r: WeeklyReport): { heading: string; lines: string[] }[] {
  const p = r.pasture;
  const deficits = p.feedBudget.filter(w => w.state === 'deficit');
  const pasture = [
    p.averageCover == null ? 'No pasture cover measured yet.' : `Average cover ${n0(p.averageCover)} kg DM/ha at the end of the week.`,
    p.growth ? `Growth ${n1(p.growth.growth)} kg DM/ha/day, measured to ${fmtDay(p.growth.day)}.` : 'No growth measured yet.',
    `${p.walks} pasture walk${p.walks === 1 ? '' : 's'} this week.`,
    p.feedBudget.length
      ? (deficits.length
        ? `Feed budget: deficit in ${deficits.length} of the next ${p.feedBudget.length} weeks (first: week of ${fmtDay(deficits[0].from)}, ${n0(deficits[0].balance ?? 0)} kg DM).`
        : `Feed budget: no deficit in the next ${p.feedBudget.length} weeks.`)
      : 'Feed budget: not worked out.',
    ...(p.feedBudgetMissing.length ? [`The feed budget still needs: ${p.feedBudgetMissing.join('; ')}.`] : []),
  ];
  const m = r.milk;
  const milk = m.days
    ? [
      `${n0(m.litres ?? 0)} litres${m.milkSolidsKg != null ? ` (${n0(m.milkSolidsKg)} kg milksolids)` : ''} over ${m.days} day${m.days === 1 ? '' : 's'} recorded.`,
      [m.fat != null && `fat ${n1(m.fat)}%`, m.protein != null && `protein ${n1(m.protein)}%`, m.scc != null && `SCC ${n0(m.scc)} cells/ml`]
        .filter(Boolean).join(', ').replace(/^./, c => c.toUpperCase()) || 'No milk quality recorded.',
    ]
    : ['No milk recorded this week.'];
  const s = r.stock;
  const stock = [
    `${s.head} head on the register at the end of the week${s.byClass.length ? `: ${s.byClass.map(c => `${c.head} ${c.stockClass.toLowerCase()}`).join(', ')}` : ''}.`,
    `${s.arrived} arrived and ${s.left} left during the week.`,
  ];
  const t = r.treatments;
  const treatments = [
    t.started ? `${t.started} treatment${t.started === 1 ? '' : 's'} started: ${t.byCondition.map(c => `${c.condition} (${c.count})`).join(', ')}.` : 'No treatments started.',
    t.milkWithholding.length
      ? `On milk withholding at the end of the week: ${t.milkWithholding.map(w => `${w.animal} (clear ${fmtWhen(w.clearAt)})`).join(', ')}.`
      : 'No animals on milk withholding at the end of the week.',
    ...(t.meatWithholding.length ? [`On meat withholding: ${t.meatWithholding.map(w => `${w.animal} (clear ${fmtWhen(w.clearAt)})`).join(', ')}.`] : []),
  ];
  const incidents = r.incidents.length
    ? r.incidents.map(i => `${fmtDay(i.occurredAt)}: ${i.type.replace(/_/g, ' ')}, ${i.severity} (${i.status}). ${i.description}`)
    : ['No incidents recorded.'];
  const j = r.jobs;
  const jobs = [
    j.done.length ? `${j.done.length} done: ${j.done.map(x => x.title).join('; ')}.` : 'No jobs completed.',
    j.overdue.length
      ? `${j.overdue.length} overdue: ${j.overdue.map(x => `${x.title} (due ${fmtDay(x.dueDate)}${x.assignedTo ? `, ${x.assignedTo}` : ''})`).join('; ')}.`
      : 'No jobs overdue.',
  ];
  const c = r.compliance;
  const compliance = [
    ...c.training.map(x => `${x.personName}: ${x.course} ${x.state === 'expired' ? 'expired' : 'expires'}${x.expiresOn ? ` ${fmtDay(x.expiresOn)}` : ''}.`),
    ...c.contractors.map(x => `${x.name} can't be given jobs: ${x.reasons.join('; ')}.`),
    ...(c.openHazards ? [`${c.openHazards} hazard${c.openHazards === 1 ? '' : 's'} still open on the register.`] : []),
  ];
  const nait = r.nait.items.length
    ? [
      `${r.nait.overdue} overdue and ${r.nait.dueSoon} due in the next 7 days.`,
      ...r.nait.items.map(i => `${i.animal}: ${i.action}${i.dueOn ? `, due ${fmtDay(i.dueOn)}` : ''}${i.overdue ? ' (overdue)' : ''}.`),
    ]
    : ['No NAIT actions due.'];
  return [
    { heading: 'Pasture and feed', lines: pasture },
    { heading: 'Milk', lines: milk },
    { heading: 'Stock', lines: stock },
    { heading: 'Treatments and withholding', lines: treatments },
    { heading: 'Incidents', lines: incidents },
    { heading: 'Jobs', lines: jobs },
    { heading: 'Compliance gaps', lines: compliance.length ? compliance : ['None found.'] },
    { heading: 'NAIT actions', lines: nait },
    ...(r.problems.length ? [{ heading: 'Not worked out', lines: r.problems }] : []),
  ];
}
