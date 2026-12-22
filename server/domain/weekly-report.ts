// The weekly farm report (build guide X5). Built from the week's records, Monday to Sunday on the
// farm's clock: pasture covers and growth (L1) and the feed budget (L6); milk and stock; treatments
// and withholding; incidents; jobs done and overdue; compliance gaps; NAIT actions due (C1). Built
// every Monday for the week before and emailed to the owners; the owner can add a note and send it on.
import { sql } from 'drizzle-orm';
import { db, systemDb, withFarmDb } from '../db';
import { MapError, rowsOf } from './farm-map';
import { registerByClass } from './stock';
import { feedBudget, latestGrowth, wedge } from './land';
import { naitQueueView } from './nait';
import { trainingCoverage } from './safety-training';
import { eligibility } from './contractor-prequal';
import { appUrl } from './accounts';
import { emailService } from '../services/email-service';
import logger from '../config/logger';
import { addDays, OPEN_NAIT_STATUSES, type NaitStatus } from '@shared/nait-rules';
import { reportSections, weekTitle, type WeeklyReport, type WeeklyReportRow } from '@shared/weekly-report';

const num = (v: unknown) => (v == null || v === '' ? null : Number(v));
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

/** The Monday on or before a day */
export function mondayOf(day: string): string {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay(); // 0 Sunday
  return addDays(day, -((weekday + 6) % 7));
}

async function farmInfo(farmId: string) {
  const [f] = rowsOf(await db.execute(sql`SELECT name, COALESCE(timezone, 'Pacific/Auckland') AS tz, settings FROM farms WHERE id = ${farmId}`)) as any[];
  if (!f) throw new MapError('Farm not found', 404);
  return { name: f.name as string, tz: f.tz as string, settings: (f.settings ?? {}) as Record<string, any> };
}

/** Works out the report for the week starting on a Monday, from the records as they are now */
export async function buildReport(farmId: string, weekStartsOn: string): Promise<WeeklyReport> {
  if (mondayOf(weekStartsOn) !== weekStartsOn) throw new MapError('A week starts on a Monday', 400);
  const farm = await farmInfo(farmId);
  const from = weekStartsOn, to = addDays(from, 6), next = addDays(from, 7);
  // The end of the week as an instant: midnight starting the next Monday on the farm's clock
  const end = sql`(${next}::timestamp AT TIME ZONE ${farm.tz})`;
  // A stored UTC time as a day on the farm's clock
  const localDay = (col: any) => sql`((${col}) AT TIME ZONE 'UTC' AT TIME ZONE ${farm.tz})::date`;
  const problems: string[] = [];
  const safely = async <T>(what: string, fallback: T, work: () => Promise<T>): Promise<T> => {
    try { return await work(); } catch (error: any) {
      logger.warn({ err: error, farmId, what }, 'Weekly report section failed');
      problems.push(`${what}: ${error?.message ?? 'could not be worked out'}`);
      return fallback;
    }
  };
  const label = sql`COALESCE(NULLIF(a.visual_id, ''), NULLIF(a.name, ''), NULLIF(a.lifetime_id, ''), 'animal')`;

  const pasture = await safely('Pasture and feed', { walks: 0, averageCover: null, growth: null, feedBudget: [], feedBudgetMissing: [] } as WeeklyReport['pasture'], async () => {
    const [walks] = rowsOf(await db.execute(sql`
      SELECT count(*)::int AS n FROM pasture_walk_sessions WHERE farm_id = ${farmId} AND walk_date BETWEEN ${from}::date AND ${to}::date`));
    const [w, growth] = await Promise.all([wedge(farmId, to), latestGrowth(farmId, to)]);
    let weeks: WeeklyReport['pasture']['feedBudget'] = [];
    let missing: string[] = [];
    try {
      const budget = await feedBudget(farmId, { start: next, weeks: 4 });
      weeks = budget.weeks.map(x => ({ from: x.from, to: x.to, state: x.state, balance: x.balance }));
      missing = budget.missing;
    } catch (error: any) { missing = [error?.message ?? 'the feed budget could not be worked out']; }
    return {
      walks: Number(walks?.n ?? 0),
      averageCover: num((w as any).averageCover),
      growth: growth ? { day: growth.day, growth: Number(growth.growth) } : null,
      feedBudget: weeks, feedBudgetMissing: missing,
    };
  });

  const milk = await safely('Milk', { days: 0, litres: null, fat: null, protein: null, scc: null } as WeeklyReport['milk'], async () => {
    const [m] = rowsOf(await db.execute(sql`
      SELECT count(DISTINCT date)::int AS days, sum(total_volume) AS litres, sum(milk_solids_kg) AS ms, avg(average_fat) AS fat,
             avg(average_protein) AS protein, avg(average_somatic_cell_count) AS scc
      FROM milk_records WHERE farm_id = ${farmId} AND date BETWEEN ${from}::date AND ${to}::date`)) as any[];
    return { days: Number(m?.days ?? 0), litres: num(m?.litres), fat: num(m?.fat), protein: num(m?.protein), scc: num(m?.scc), milkSolidsKg: num(m?.ms) };
  });

  const stock = await safely('Stock', { head: 0, byClass: [], arrived: 0, left: 0 } as WeeklyReport['stock'], async () => {
    const byClass = Object.entries(await registerByClass(farmId, to) as Record<string, number>)
      .filter(([, head]) => head > 0).map(([stockClass, head]) => ({ stockClass, head }));
    const [moves] = rowsOf(await db.execute(sql`
      SELECT count(*) FILTER (WHERE start_date BETWEEN ${from}::date AND ${to}::date)::int AS arrived,
             count(*) FILTER (WHERE date_removed BETWEEN ${from}::date AND ${to}::date)::int AS left
      FROM animals WHERE farm_id = ${farmId} AND deleted_at IS NULL`)) as any[];
    return { head: byClass.reduce((s, c) => s + c.head, 0), byClass, arrived: Number(moves?.arrived ?? 0), left: Number(moves?.left ?? 0) };
  });

  const treatments = await safely('Treatments and withholding', { started: 0, byCondition: [], milkWithholding: [], meatWithholding: [] } as WeeklyReport['treatments'], async () => {
    const started = rowsOf(await db.execute(sql`
      SELECT COALESCE(c.name, NULLIF(t.condition, ''), 'No condition given') AS condition, count(*)::int AS n
      FROM animal_treatments t LEFT JOIN conditions c ON c.id = t.condition_id
      WHERE t.farm_id = ${farmId} AND t.deleted_at IS NULL AND left(t.date_time, 10) BETWEEN ${from} AND ${to}
      GROUP BY 1 ORDER BY 2 DESC, 1`)) as any[];
    const withheld = (col: 'milk_clear_at' | 'meat_clear_at') => db.execute(sql`
      SELECT ${label} AS animal, max(${sql.identifier(col)}) AS clear_at
      FROM animal_treatments t JOIN animals a ON a.id = t.animal_id
      WHERE t.farm_id = ${farmId} AND t.deleted_at IS NULL AND ${sql.identifier(col)} > ${end}
        AND left(t.date_time, 10) <= ${to}
      GROUP BY 1 ORDER BY 2`).then(rowsOf);
    const [milkRows, meatRows] = await Promise.all([withheld('milk_clear_at'), withheld('meat_clear_at')]);
    return {
      started: started.reduce((s, r) => s + Number(r.n), 0),
      byCondition: started.map(r => ({ condition: r.condition, count: Number(r.n) })),
      milkWithholding: milkRows.map((r: any) => ({ animal: r.animal, clearAt: iso(r.clear_at)! })),
      meatWithholding: meatRows.map((r: any) => ({ animal: r.animal, clearAt: iso(r.clear_at)! })),
    };
  });

  const incidents = await safely('Incidents', [] as WeeklyReport['incidents'], async () => (rowsOf(await db.execute(sql`
      SELECT occurred_at, type, severity, description, status FROM safety_incidents
      WHERE farm_id = ${farmId} AND ${localDay(sql`occurred_at`)} BETWEEN ${from}::date AND ${to}::date
      ORDER BY occurred_at`)) as any[]).map(r => ({
    occurredAt: iso(r.occurred_at)!, type: r.type, severity: r.severity, description: r.description, status: r.status,
  })));

  const jobs = await safely('Jobs', { done: [], overdue: [] } as WeeklyReport['jobs'], async () => {
    const done = rowsOf(await db.execute(sql`
      SELECT title, completed_at FROM jobs
      WHERE farm_id = ${farmId} AND status = 'completed' AND ${localDay(sql`completed_at`)} BETWEEN ${from}::date AND ${to}::date
      ORDER BY completed_at`)) as any[];
    const overdue = rowsOf(await db.execute(sql`
      SELECT j.title, j.due_date, u.name AS assigned_to FROM jobs j LEFT JOIN users u ON u.id = j.assigned_to_id
      WHERE j.farm_id = ${farmId} AND j.status IN ('open', 'in_progress', 'blocked') AND j.due_date IS NOT NULL
        AND ${localDay(sql`j.due_date`)} <= ${to}::date
        AND (j.completed_at IS NULL OR j.completed_at >= (${end} AT TIME ZONE 'UTC'))
      ORDER BY j.due_date`)) as any[];
    return {
      done: done.map(r => ({ title: r.title, completedAt: iso(r.completed_at)! })),
      overdue: overdue.map(r => ({ title: r.title, dueDate: iso(r.due_date)!.slice(0, 10), assignedTo: r.assigned_to ?? null })),
    };
  });

  const compliance = await safely('Compliance gaps', { training: [], contractors: [], openHazards: 0 } as WeeklyReport['compliance'], async () => {
    const coverage = await trainingCoverage(farmId);
    const approved = rowsOf(await db.execute(sql`
      SELECT id, company_name FROM contractors
      WHERE farm_id = ${farmId} AND is_active AND pre_qualification_status = 'approved' ORDER BY company_name`)) as any[];
    const contractors: WeeklyReport['compliance']['contractors'] = [];
    for (const c of approved) {
      const e = await eligibility(farmId, c.id);
      if (!e.eligible) contractors.push({ name: c.company_name, reasons: e.reasons });
    }
    const [h] = rowsOf(await db.execute(sql`SELECT count(*)::int AS n FROM farm_hazards WHERE farm_id = ${farmId} AND status <> 'resolved'`)) as any[];
    return {
      training: coverage.expiring.map(t => ({ personName: t.personName, course: t.course, state: t.state as 'expiring' | 'expired', expiresOn: t.expiresOn })),
      contractors, openHazards: Number(h?.n ?? 0),
    };
  });

  const nait = await safely('NAIT actions', { overdue: 0, dueSoon: 0, items: [] } as WeeklyReport['nait'], async () => {
    const view = await naitQueueView(farmId, { sync: false });
    const horizon = addDays(view.today, 7);
    const due = view.items.filter(i => OPEN_NAIT_STATUSES.includes(i.status as NaitStatus))
      .filter(i => i.overdue || (i.dueOn != null && i.dueOn <= horizon));
    return {
      overdue: due.filter(i => i.overdue).length, dueSoon: due.filter(i => !i.overdue).length,
      items: due.map(i => ({ animal: i.animal, action: i.actionLabel, dueOn: i.dueOn, overdue: i.overdue })),
    };
  });

  return {
    farmName: farm.name, week: { from, to }, builtAt: new Date().toISOString(),
    pasture, milk, stock, treatments, incidents, jobs, compliance, nait, problems,
  };
}

function rowOut(r: any, sends: any[]): WeeklyReportRow {
  return {
    id: r.id, weekStartsOn: typeof r.week_starts_on === 'string' ? r.week_starts_on.slice(0, 10) : new Date(r.week_starts_on).toISOString().slice(0, 10),
    report: r.report, note: r.note ?? null, builtAt: iso(r.built_at)!, emailedAt: iso(r.emailed_at),
    sends: sends.filter(s => s.report_id === r.id).map(s => ({ to: s.sent_to, sentAt: iso(s.sent_at)!, sentBy: s.sent_by ?? null })),
  };
}

export async function listReports(farmId: string): Promise<WeeklyReportRow[]> {
  const rows = rowsOf(await db.execute(sql`
    SELECT id, week_starts_on::text, report, note, built_at, emailed_at FROM weekly_reports
    WHERE farm_id = ${farmId} ORDER BY week_starts_on DESC LIMIT 26`)) as any[];
  const sends = rows.length ? rowsOf(await db.execute(sql`
    SELECT s.report_id, s.sent_to, s.sent_at, u.name AS sent_by FROM weekly_report_sends s LEFT JOIN users u ON u.id = s.sent_by
    WHERE s.farm_id = ${farmId} ORDER BY s.sent_at`)) as any[] : [];
  return rows.map(r => rowOut(r, sends));
}

async function getReport(farmId: string, id: string) {
  const [r] = rowsOf(await db.execute(sql`
    SELECT id, week_starts_on::text, report, note, built_at, emailed_at FROM weekly_reports WHERE farm_id = ${farmId} AND id = ${id}`)) as any[];
  if (!r) throw new MapError('Report not found', 404);
  return rowOut(r, []);
}

/** Builds (or builds again from the records as they are now) a week's report and keeps it */
export async function saveReport(farmId: string, weekStartsOn: string): Promise<WeeklyReportRow> {
  const report = await buildReport(farmId, weekStartsOn);
  const [r] = rowsOf(await db.execute(sql`
    INSERT INTO weekly_reports (farm_id, week_starts_on, report, built_at)
    VALUES (${farmId}, ${weekStartsOn}::date, ${JSON.stringify(report)}::jsonb, now())
    ON CONFLICT (farm_id, week_starts_on) DO UPDATE SET report = EXCLUDED.report, built_at = now()
    RETURNING id, week_starts_on::text, report, note, built_at, emailed_at`)) as any[];
  return rowOut(r, []);
}

export async function setNote(farmId: string, id: string, note: unknown) {
  if (note != null && typeof note !== 'string') throw new MapError('The note must be text', 400);
  const text = typeof note === 'string' && note.trim() ? note.trim().slice(0, 4000) : null;
  await getReport(farmId, id);
  await db.execute(sql`UPDATE weekly_reports SET note = ${text} WHERE farm_id = ${farmId} AND id = ${id}`);
  return { note: text };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The report as an email: text and HTML, with the owner's note on top when there is one */
export function reportEmail(row: Pick<WeeklyReportRow, 'report' | 'note'>, opts: { from?: string; link?: string }) {
  const sections = reportSections(row.report);
  const title = weekTitle(row.report);
  const intro = opts.from ? `${opts.from} sent you ${row.report.farmName}'s weekly report from Pulse.` : null;
  const text = [
    title, '',
    ...(intro ? [intro, ''] : []),
    ...(row.note ? ['Note:', row.note, ''] : []),
    ...sections.flatMap(s => [s.heading.toUpperCase(), ...s.lines.map(l => `- ${l}`), '']),
    ...(opts.link ? [`Open it in Pulse: ${opts.link}`] : []),
  ].join('\n');
  const html = `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;line-height:1.5;color:#333">
<div style="max-width:640px;margin:0 auto;padding:20px">
<div style="background:#1e3932;color:#fff;padding:16px 20px"><strong>Pulse</strong></div>
<div style="padding:20px;background:#f9f9f9">
<h2 style="margin-top:0">${escapeHtml(title)}</h2>
${intro ? `<p>${escapeHtml(intro)}</p>` : ''}
${row.note ? `<div style="border-left:4px solid #1e3932;padding:8px 12px;background:#fff;margin-bottom:16px"><strong>Note</strong><br>${escapeHtml(row.note).replace(/\n/g, '<br>')}</div>` : ''}
${sections.map(s => `<h3 style="margin-bottom:4px">${escapeHtml(s.heading)}</h3><ul style="margin-top:0">${s.lines.map(l => `<li>${escapeHtml(l)}</li>`).join('')}</ul>`).join('\n')}
${opts.link ? `<p><a href="${escapeHtml(opts.link)}" style="display:inline-block;padding:10px 20px;background:#1e3932;color:#fff;text-decoration:none;border-radius:5px">Open it in Pulse</a></p>` : ''}
</div>
<p style="font-size:12px;color:#666;text-align:center">Built from the farm's records in Pulse.</p>
</div></body></html>`;
  return { subject: title, text, html };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The owner sends a week's report on (to a consultant, the bank): logged */
export async function sendOn(farmId: string, userId: string, id: string, to: unknown) {
  if (typeof to !== 'string' || !EMAIL.test(to.trim())) throw new MapError('Give an email address to send it to', 400);
  const row = await getReport(farmId, id);
  const [{ note }] = rowsOf(await db.execute(sql`SELECT note FROM weekly_reports WHERE id = ${id}`)) as any[];
  const [me] = rowsOf(await db.execute(sql`SELECT name, email FROM users WHERE id = ${userId}`)) as any[];
  const email = reportEmail({ report: row.report, note }, { from: me?.name || me?.email || 'The farm' });
  const sent = await emailService.sendEmail({ to: to.trim(), subject: email.subject, text: email.text, html: email.html });
  if (!sent.success) throw new MapError(`The email didn't go: ${sent.error ?? 'unknown error'}`, 502);
  await db.execute(sql`INSERT INTO weekly_report_sends (farm_id, report_id, sent_to, sent_by) VALUES (${farmId}, ${id}, ${to.trim().toLowerCase()}, ${userId})`);
  return { sentTo: to.trim().toLowerCase() };
}

export async function emailSettings(farmId: string) {
  const { settings } = await farmInfo(farmId);
  return { emailOwners: settings.weeklyReportEmail !== false };
}

export async function setEmailSettings(farmId: string, emailOwners: unknown) {
  if (typeof emailOwners !== 'boolean') throw new MapError('Say whether to email the owners', 400);
  await db.execute(sql`UPDATE farms SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{weeklyReportEmail}', ${JSON.stringify(emailOwners)}::jsonb), updated_at = now() WHERE id = ${farmId}`);
  return { emailOwners };
}

/** Emails a saved report to the farm's owners and marks it emailed */
export async function emailOwners(farmId: string, row: WeeklyReportRow) {
  const owners = rowsOf(await db.execute(sql`
    SELECT u.email FROM farm_members fm JOIN users u ON u.id = fm.user_id
    WHERE fm.farm_id = ${farmId} AND fm.role = 'owner' AND fm.is_active AND u.is_active AND u.email IS NOT NULL`)) as any[];
  const email = reportEmail(row, { link: `${appUrl()}/app/weekly-report?week=${row.weekStartsOn}` });
  let sent = 0;
  for (const o of owners) {
    const result = await emailService.sendEmail({ to: o.email, subject: email.subject, text: email.text, html: email.html });
    if (result.success) sent++;
    else logger.warn({ farmId, error: result.error }, 'Weekly report email not sent');
  }
  if (sent) await db.execute(sql`UPDATE weekly_reports SET emailed_at = now() WHERE id = ${row.id}`);
  return sent;
}

let lastRun = 0;
/**
 * On Mondays from 6am on each farm's clock: last week's report, built once and emailed to the owners.
 * Runs at most every 15 minutes; a farm whose report exists already is skipped.
 */
export async function runWeeklyReports(force = false) {
  if (!force && Date.now() - lastRun < 15 * 60_000) return;
  lastRun = Date.now();
  const farms = rowsOf(await systemDb.execute(sql`
    SELECT f.id, COALESCE(f.timezone, 'Pacific/Auckland') AS tz FROM farms f
    WHERE EXISTS (SELECT 1 FROM farm_members fm WHERE fm.farm_id = f.id AND fm.role = 'owner' AND fm.is_active)`)) as any[];
  for (const f of farms) {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: f.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' })
      .formatToParts(new Date());
    const get = (t: string) => parts.find(p => p.type === t)?.value ?? '';
    if (!force && (get('weekday') !== 'Mon' || Number(get('hour')) < 6)) continue;
    const today = `${get('year')}-${get('month')}-${get('day')}`;
    const week = addDays(mondayOf(today), -7);
    try {
      await withFarmDb(f.id, async () => {
        const [have] = rowsOf(await db.execute(sql`SELECT 1 FROM weekly_reports WHERE farm_id = ${f.id} AND week_starts_on = ${week}::date`));
        if (have) return;
        const row = await saveReport(f.id, week);
        if ((await emailSettings(f.id)).emailOwners) await emailOwners(f.id, row);
      });
    } catch (error) {
      logger.error({ err: error, farmId: f.id }, 'Weekly report failed');
    }
  }
}

