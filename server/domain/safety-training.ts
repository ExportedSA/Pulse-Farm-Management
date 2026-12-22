import { sql } from 'drizzle-orm';
import { db } from '../db';
import { jobs, jobAssignments } from '@shared/schema';
import { COMPETENCY_EXAMPLES, JOB_CATEGORIES, trainingState, type TrainingState } from '@shared/safety';
import { MapError, isoUtc, rowsOf } from './farm-map';
import { attachmentsFor, toApiAttachment } from './attachments';
import { listFarmUserIds } from './farms';
import { farmToday } from './stock';

// Health and safety, part 1 (build guide S1): the farm's own list of competencies, the training
// people have done (a training record can give a competency until it expires), jobs that need a
// competency, and safety meetings whose actions become jobs.

export const JOB_CATEGORY_KEYS = JOB_CATEGORIES.map(c => c.key) as [string, ...string[]];
const day = (v: unknown) => (v == null ? null : String(v).slice(0, 10));

// ===== Competencies =====

export interface CompetencyInput {
  name: string;
  description?: string | null;
  jobCategories?: string[];
}

export async function listCompetencies(farmId: string, opts: { includeArchived?: boolean } = {}) {
  const today = await farmToday(farmId);
  const rows = rowsOf(await db.execute(sql`
    SELECT c.id, c.name, c.description, c.job_categories AS "jobCategories", c.archived_at AS "archivedAt"
    FROM safety_competencies c
    WHERE c.farm_id = ${farmId} ${opts.includeArchived ? sql`` : sql`AND c.archived_at IS NULL`}
    ORDER BY c.archived_at NULLS FIRST, lower(c.name)`));
  const held = await heldCompetencies(farmId, today);
  return rows.map(r => {
    const people = held.filter(h => h.competencyId === r.id);
    return {
      ...r,
      archivedAt: isoUtc(r.archivedAt),
      current: people.filter(p => p.state === 'current').length,
      expiring: people.filter(p => p.state === 'expiring').length,
      expired: people.filter(p => p.state === 'expired').length,
    };
  });
}

async function mustCompetency(farmId: string, id: string) {
  const [row] = rowsOf(await db.execute(sql`
    SELECT id, name, archived_at AS "archivedAt" FROM safety_competencies WHERE id = ${id} AND farm_id = ${farmId}`));
  if (!row) throw new MapError('Competency not found', 404);
  return row as { id: string; name: string; archivedAt: string | null };
}

const cleanCategories = (list: string[] | undefined) =>
  Array.from(new Set((list ?? []).filter(c => (JOB_CATEGORY_KEYS as string[]).includes(c))));

export async function createCompetency(farmId: string, input: CompetencyInput) {
  const name = input.name.trim();
  if (!name) throw new MapError('Give the competency a name');
  const [row] = rowsOf(await db.execute(sql`
    INSERT INTO safety_competencies (farm_id, name, description, job_categories)
    VALUES (${farmId}, ${name}, ${input.description?.trim() || null}, ${JSON.stringify(cleanCategories(input.jobCategories))}::jsonb)
    RETURNING id, name`));
  return row;
}

export async function updateCompetency(farmId: string, id: string, input: Partial<CompetencyInput> & { archived?: boolean }) {
  await mustCompetency(farmId, id);
  const sets = [];
  if (input.name !== undefined) {
    if (!input.name.trim()) throw new MapError('Give the competency a name');
    sets.push(sql`name = ${input.name.trim()}`);
  }
  if (input.description !== undefined) sets.push(sql`description = ${input.description?.trim() || null}`);
  if (input.jobCategories !== undefined) sets.push(sql`job_categories = ${JSON.stringify(cleanCategories(input.jobCategories))}::jsonb`);
  if (input.archived !== undefined) sets.push(input.archived ? sql`archived_at = COALESCE(archived_at, now())` : sql`archived_at = NULL`);
  if (sets.length === 0) return { id };
  await db.execute(sql`UPDATE safety_competencies SET ${sql.join(sets, sql`, `)} WHERE id = ${id} AND farm_id = ${farmId}`);
  return { id };
}

/** Adds the starting examples the farm doesn't already have (by name) */
export async function addExampleCompetencies(farmId: string) {
  const have = new Set(rowsOf(await db.execute(sql`
    SELECT lower(name) AS name FROM safety_competencies WHERE farm_id = ${farmId} AND archived_at IS NULL`)).map(r => r.name));
  const added = [];
  for (const example of COMPETENCY_EXAMPLES) {
    if (have.has(example.name.toLowerCase())) continue;
    added.push(await createCompetency(farmId, { name: example.name, jobCategories: [...example.jobCategories] }));
  }
  return added;
}

// ===== Training records =====
// Kept in staff_certifications (the staff page's certifications), each tied to the person's staff
// profile on this farm. A record with a competency gives that competency until it expires.

export interface TrainingInput {
  userId: string;
  course: string;
  provider?: string | null;
  completedOn: string;
  expiresOn?: string | null;
  competencyId?: string | null;
  certificateNumber?: string | null;
  notes?: string | null;
}

async function profileFor(farmId: string, userId: string) {
  const members = await listFarmUserIds(farmId);
  if (!members.includes(userId)) throw new MapError('That person is not on this farm', 404);
  const [found] = rowsOf(await db.execute(sql`
    SELECT id FROM staff_profiles WHERE farm_id = ${farmId} AND user_id = ${userId} ORDER BY is_active DESC, created_at LIMIT 1`));
  if (found) return found.id as string;
  const [made] = rowsOf(await db.execute(sql`
    INSERT INTO staff_profiles (farm_id, user_id) VALUES (${farmId}, ${userId}) RETURNING id`));
  return made.id as string;
}

function checkDates(completedOn: string | null | undefined, expiresOn: string | null | undefined) {
  if (!completedOn || !/^\d{4}-\d{2}-\d{2}$/.test(completedOn)) throw new MapError('Give the date the training was done');
  if (expiresOn && expiresOn < completedOn) throw new MapError('The expiry date is before the training date');
}

const TRAINING_COLUMNS = sql`
  c.id, sp.user_id AS "userId", u.name AS "personName", c.name AS course, c.issuing_body AS provider,
  c.issue_date AS "completedOn", c.expiry_date AS "expiresOn", c.competency_id AS "competencyId",
  k.name AS "competencyName", c.certificate_number AS "certificateNumber", c.notes, c.reminder_days AS "reminderDays",
  c.document_url AS "documentUrl"`;

export async function listTraining(farmId: string, opts: { userId?: string } = {}) {
  const today = await farmToday(farmId);
  const rows = rowsOf(await db.execute(sql`
    SELECT ${TRAINING_COLUMNS}
    FROM staff_certifications c
    JOIN staff_profiles sp ON sp.id = c.staff_profile_id
    JOIN users u ON u.id = sp.user_id
    LEFT JOIN safety_competencies k ON k.id = c.competency_id
    WHERE c.farm_id = ${farmId} ${opts.userId ? sql`AND sp.user_id = ${opts.userId}` : sql``}
    ORDER BY u.name, c.issue_date DESC NULLS LAST`));
  const files = await attachmentsFor('training_record', rows.map(r => r.id));
  return rows.map(r => ({
    ...r,
    completedOn: day(r.completedOn),
    expiresOn: day(r.expiresOn),
    state: trainingState(day(r.expiresOn), today, r.reminderDays ?? 30),
    files: (files.get(r.id) ?? []).map(toApiAttachment),
  }));
}

export async function createTraining(farmId: string, input: TrainingInput) {
  checkDates(input.completedOn, input.expiresOn);
  if (!input.course?.trim()) throw new MapError('Give the course or training a name');
  if (input.competencyId) await mustCompetency(farmId, input.competencyId);
  const profileId = await profileFor(farmId, input.userId);
  const today = await farmToday(farmId);
  const [row] = rowsOf(await db.execute(sql`
    INSERT INTO staff_certifications (farm_id, staff_profile_id, name, type, issuing_body, certificate_number, issue_date, expiry_date, competency_id, notes, status)
    VALUES (${farmId}, ${profileId}, ${input.course.trim()}, 'training', ${input.provider?.trim() || null}, ${input.certificateNumber?.trim() || null},
      ${input.completedOn}, ${input.expiresOn || null}, ${input.competencyId || null}, ${input.notes?.trim() || null},
      ${input.expiresOn && input.expiresOn < today ? 'expired' : 'active'})
    RETURNING id`));
  return row as { id: string };
}

export async function trainingExists(farmId: string, id: string) {
  return rowsOf(await db.execute(sql`SELECT 1 FROM staff_certifications WHERE id = ${id} AND farm_id = ${farmId}`)).length > 0;
}

export async function updateTraining(farmId: string, id: string, input: Partial<Omit<TrainingInput, 'userId'>>) {
  const [current] = rowsOf(await db.execute(sql`
    SELECT issue_date AS "completedOn", expiry_date AS "expiresOn" FROM staff_certifications WHERE id = ${id} AND farm_id = ${farmId}`));
  if (!current) throw new MapError('Training record not found', 404);
  const completedOn = input.completedOn !== undefined ? input.completedOn : day(current.completedOn);
  const expiresOn = input.expiresOn !== undefined ? input.expiresOn : day(current.expiresOn);
  checkDates(completedOn, expiresOn);
  if (input.competencyId) await mustCompetency(farmId, input.competencyId);
  const sets = [sql`updated_at = now()`];
  if (input.course !== undefined) {
    if (!input.course.trim()) throw new MapError('Give the course or training a name');
    sets.push(sql`name = ${input.course.trim()}`);
  }
  if (input.provider !== undefined) sets.push(sql`issuing_body = ${input.provider?.trim() || null}`);
  if (input.certificateNumber !== undefined) sets.push(sql`certificate_number = ${input.certificateNumber?.trim() || null}`);
  if (input.completedOn !== undefined) sets.push(sql`issue_date = ${input.completedOn}`);
  if (input.expiresOn !== undefined) sets.push(sql`expiry_date = ${input.expiresOn || null}`);
  if (input.competencyId !== undefined) sets.push(sql`competency_id = ${input.competencyId || null}`);
  if (input.notes !== undefined) sets.push(sql`notes = ${input.notes?.trim() || null}`);
  await db.execute(sql`UPDATE staff_certifications SET ${sql.join(sets, sql`, `)} WHERE id = ${id} AND farm_id = ${farmId}`);
  return { id };
}

export async function deleteTraining(farmId: string, id: string) {
  if (!(await trainingExists(farmId, id))) throw new MapError('Training record not found', 404);
  await db.execute(sql`DELETE FROM attachments WHERE farm_id = ${farmId} AND entity_type = 'training_record' AND entity_id = ${id}`);
  await db.execute(sql`DELETE FROM staff_certifications WHERE id = ${id} AND farm_id = ${farmId}`);
}

// ===== Who holds what =====

/** Each person's best standing for each competency they've been trained in */
async function heldCompetencies(farmId: string, today: string) {
  const rows = rowsOf(await db.execute(sql`
    SELECT sp.user_id AS "userId", c.competency_id AS "competencyId", c.expiry_date AS "expiresOn", c.reminder_days AS "reminderDays"
    FROM staff_certifications c JOIN staff_profiles sp ON sp.id = c.staff_profile_id
    WHERE c.farm_id = ${farmId} AND c.competency_id IS NOT NULL`));
  const rank: Record<string, number> = { current: 3, expiring: 2, expired: 1 };
  const best = new Map<string, { userId: string; competencyId: string; state: Exclude<TrainingState, 'none'>; expiresOn: string | null }>();
  for (const r of rows) {
    const expiresOn = day(r.expiresOn);
    const state = trainingState(expiresOn, today, r.reminderDays ?? 30);
    const key = `${r.userId}:${r.competencyId}`;
    const was = best.get(key);
    if (!was || rank[state] > rank[was.state] || (rank[state] === rank[was.state] && (expiresOn ?? '9999') > (was.expiresOn ?? '9999'))) {
      best.set(key, { userId: r.userId, competencyId: r.competencyId, state, expiresOn });
    }
  }
  return Array.from(best.values());
}

/** The competencies a job needs: the one picked on it, and any the farm ties to its category */
export async function competenciesForJob(farmId: string, job: { requiredCompetencyId?: string | null; category?: string | null }) {
  const rows = rowsOf(await db.execute(sql`
    SELECT id, name FROM safety_competencies
    WHERE farm_id = ${farmId} AND archived_at IS NULL
      AND (id = ${job.requiredCompetencyId ?? null}::uuid OR job_categories @> jsonb_build_array(${job.category ?? ''}::text))`));
  return rows as { id: string; name: string }[];
}

export interface CompetencyGap {
  userId: string;
  personName: string;
  competencyId: string;
  competencyName: string;
  state: 'none' | 'expired';
  expiredOn: string | null;
  message: string;
}

/** People who don't hold a current competency the job needs. Expiring soon still counts as current. */
export async function competencyGaps(farmId: string, competencies: { id: string; name: string }[], userIds: string[]): Promise<CompetencyGap[]> {
  if (competencies.length === 0 || userIds.length === 0) return [];
  const today = await farmToday(farmId);
  const held = await heldCompetencies(farmId, today);
  const names = new Map(rowsOf(await db.execute(sql`
    SELECT id, name FROM users WHERE id IN (${sql.join(userIds.map(id => sql`${id}`), sql`, `)})`)).map(r => [r.id, r.name]));
  const gaps: CompetencyGap[] = [];
  for (const userId of userIds) {
    for (const c of competencies) {
      const h = held.find(x => x.userId === userId && x.competencyId === c.id);
      if (h && h.state !== 'expired') continue;
      const personName = names.get(userId) ?? 'Someone';
      gaps.push({
        userId, personName, competencyId: c.id, competencyName: c.name,
        state: h ? 'expired' : 'none', expiredOn: h?.expiresOn ?? null,
        message: h
          ? `${personName}'s ${c.name} competency expired on ${h.expiresOn}`
          : `${personName} has no ${c.name} competency recorded`,
      });
    }
  }
  return gaps;
}

// ===== Safety meetings =====

export interface MeetingAction { title: string; assignedTo?: string[]; dueDate?: string | null; notes?: string | null }
export interface MeetingInput {
  heldOn: string;
  topics: string;
  notes?: string | null;
  attendeeIds?: string[];
  otherAttendees?: string | null;
  hazardIds?: string[];
}

async function checkMeeting(farmId: string, input: Partial<MeetingInput>) {
  if (input.heldOn !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(input.heldOn)) throw new MapError('Give the date of the meeting');
  if (input.topics !== undefined && !input.topics.trim()) throw new MapError('Say what was talked about');
  if (input.attendeeIds?.length) {
    const members = new Set(await listFarmUserIds(farmId));
    if (input.attendeeIds.some(id => !members.has(id))) throw new MapError('Someone on the attendee list is not on this farm');
  }
  if (input.hazardIds?.length) {
    const found = rowsOf(await db.execute(sql`
      SELECT id FROM farm_hazards WHERE farm_id = ${farmId} AND id IN (${sql.join(input.hazardIds.map(id => sql`${id}`), sql`, `)})`));
    if (found.length !== new Set(input.hazardIds).size) throw new MapError('A hazard on the list is not in this farm\'s register');
  }
}

export async function listMeetings(farmId: string, opts: { from?: string; to?: string } = {}) {
  const rows = rowsOf(await db.execute(sql`
    SELECT m.id, m.held_on AS "heldOn", m.topics, m.notes, m.attendee_ids AS "attendeeIds", m.other_attendees AS "otherAttendees",
      m.hazard_ids AS "hazardIds", m.created_at AS "createdAt", u.name AS "createdByName"
    FROM safety_meetings m LEFT JOIN users u ON u.id = m.created_by
    WHERE m.farm_id = ${farmId}
      ${opts.from ? sql`AND m.held_on >= ${opts.from}` : sql``}
      ${opts.to ? sql`AND m.held_on <= ${opts.to}` : sql``}
    ORDER BY m.held_on DESC, m.created_at DESC`));
  if (rows.length === 0) return [];
  const ids = rows.map(r => r.id);
  const people = new Map(rowsOf(await db.execute(sql`
    SELECT u.id, u.name FROM farm_members fm JOIN users u ON u.id = fm.user_id WHERE fm.farm_id = ${farmId}`)).map(r => [r.id, r.name]));
  const hazards = new Map(rowsOf(await db.execute(sql`
    SELECT id, title FROM farm_hazards WHERE farm_id = ${farmId}`)).map(r => [r.id, r.title]));
  const actions = rowsOf(await db.execute(sql`
    SELECT mj.meeting_id AS "meetingId", j.id, j.title, j.status, j.due_date AS "dueDate",
      COALESCE((SELECT json_agg(u.name ORDER BY u.name) FROM job_assignments a JOIN users u ON u.id = a.user_id WHERE a.job_id = j.id), '[]') AS "assignedToNames"
    FROM safety_meeting_jobs mj JOIN jobs j ON j.id = mj.job_id
    WHERE mj.farm_id = ${farmId} AND mj.meeting_id IN (${sql.join(ids.map(id => sql`${id}`), sql`, `)})
    ORDER BY j.created_at`));
  return rows.map(r => ({
    ...r,
    heldOn: day(r.heldOn),
    createdAt: isoUtc(r.createdAt),
    attendees: (r.attendeeIds as string[]).map(id => ({ id, name: people.get(id) ?? 'Former member' })),
    hazards: (r.hazardIds as string[]).map(id => ({ id, title: hazards.get(id) ?? 'Removed hazard' })),
    actions: actions.filter(a => a.meetingId === r.id).map(({ meetingId: _m, ...a }) => ({ ...a, dueDate: day(a.dueDate) })),
  }));
}

async function mustMeeting(farmId: string, id: string) {
  const [row] = rowsOf(await db.execute(sql`SELECT id, held_on AS "heldOn" FROM safety_meetings WHERE id = ${id} AND farm_id = ${farmId}`));
  if (!row) throw new MapError('Meeting not found', 404);
  return row;
}

export async function createMeeting(farmId: string, userId: string, input: MeetingInput, actions: MeetingAction[] = []) {
  await checkMeeting(farmId, input);
  const [row] = rowsOf(await db.execute(sql`
    INSERT INTO safety_meetings (farm_id, held_on, topics, notes, attendee_ids, other_attendees, hazard_ids, created_by)
    VALUES (${farmId}, ${input.heldOn}, ${input.topics.trim()}, ${input.notes?.trim() || null},
      ${JSON.stringify(Array.from(new Set(input.attendeeIds ?? [])))}::jsonb, ${input.otherAttendees?.trim() || null},
      ${JSON.stringify(Array.from(new Set(input.hazardIds ?? [])))}::jsonb, ${userId})
    RETURNING id`));
  const made = [];
  for (const action of actions) made.push(await addMeetingAction(farmId, userId, row.id, action));
  return { id: row.id as string, jobs: made };
}

export async function updateMeeting(farmId: string, id: string, input: Partial<MeetingInput>) {
  await mustMeeting(farmId, id);
  await checkMeeting(farmId, input);
  const sets = [];
  if (input.heldOn !== undefined) sets.push(sql`held_on = ${input.heldOn}`);
  if (input.topics !== undefined) sets.push(sql`topics = ${input.topics.trim()}`);
  if (input.notes !== undefined) sets.push(sql`notes = ${input.notes?.trim() || null}`);
  if (input.attendeeIds !== undefined) sets.push(sql`attendee_ids = ${JSON.stringify(Array.from(new Set(input.attendeeIds)))}::jsonb`);
  if (input.otherAttendees !== undefined) sets.push(sql`other_attendees = ${input.otherAttendees?.trim() || null}`);
  if (input.hazardIds !== undefined) sets.push(sql`hazard_ids = ${JSON.stringify(Array.from(new Set(input.hazardIds)))}::jsonb`);
  if (sets.length) await db.execute(sql`UPDATE safety_meetings SET ${sql.join(sets, sql`, `)} WHERE id = ${id} AND farm_id = ${farmId}`);
  return { id };
}

/** Deletes the meeting record; the jobs its actions made stay on the job board */
export async function deleteMeeting(farmId: string, id: string) {
  await mustMeeting(farmId, id);
  await db.execute(sql`DELETE FROM safety_meetings WHERE id = ${id} AND farm_id = ${farmId}`);
}

/** An action from the meeting, made into a job on the board and linked to the meeting */
export async function addMeetingAction(farmId: string, userId: string, meetingId: string, action: MeetingAction) {
  const meeting = await mustMeeting(farmId, meetingId);
  const title = action.title?.trim();
  if (!title) throw new MapError('Say what needs doing');
  if (action.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(action.dueDate)) throw new MapError('Use a date like 2027-03-31');
  const members = new Set(await listFarmUserIds(farmId));
  const assignees = Array.from(new Set((action.assignedTo ?? []).filter(id => members.has(id))));
  if ((action.assignedTo ?? []).length !== assignees.length) throw new MapError('Someone the action is given to is not on this farm');
  const people = assignees.length ? assignees : [userId];
  return db.transaction(async tx => {
    const due = action.dueDate ? new Date(`${action.dueDate}T00:00:00Z`) : null;
    const [job] = await tx.insert(jobs).values({
      farmId, createdById: userId, title: title.slice(0, 255),
      description: [`Action from the safety meeting on ${day(meeting.heldOn)}.`, action.notes?.trim()].filter(Boolean).join('\n'),
      category: 'safety', status: 'open', priority: 'medium',
      // Job dates are midnight UTC of the day
      startDate: due ?? new Date(`${await farmToday(farmId)}T00:00:00Z`), dueDate: due,
      tags: ['Safety meeting'],
    } as any).returning({ id: jobs.id, title: jobs.title, status: jobs.status, dueDate: jobs.dueDate });
    await tx.insert(jobAssignments).values(people.map(id => ({ jobId: job.id, userId: id })));
    await tx.execute(sql`INSERT INTO safety_meeting_jobs (farm_id, meeting_id, job_id) VALUES (${farmId}, ${meetingId}, ${job.id})`);
    return { ...job, dueDate: job.dueDate ? job.dueDate.toISOString().slice(0, 10) : null, assignedTo: people };
  });
}

// ===== For the safety report =====

/** Training coverage: for each competency, who on the farm holds it, who's expiring or expired, and who has none */
export async function trainingCoverage(farmId: string) {
  const today = await farmToday(farmId);
  const competencies = rowsOf(await db.execute(sql`
    SELECT id, name FROM safety_competencies WHERE farm_id = ${farmId} AND archived_at IS NULL ORDER BY lower(name)`));
  const people = rowsOf(await db.execute(sql`
    SELECT u.id, u.name, fm.role FROM farm_members fm JOIN users u ON u.id = fm.user_id
    WHERE fm.farm_id = ${farmId} AND fm.is_active AND u.is_active AND fm.role IN ('owner', 'manager', 'worker')
    ORDER BY u.name`));
  const held = await heldCompetencies(farmId, today);
  const expiringSoon = (await listTraining(farmId)).filter(t => t.state === 'expiring' || t.state === 'expired')
    .map(t => ({ id: t.id, personName: t.personName, course: t.course, competencyName: t.competencyName, expiresOn: t.expiresOn, state: t.state }));
  return {
    asOf: today,
    people: people.length,
    competencies: competencies.map(c => {
      const rows = people.map(p => {
        const h = held.find(x => x.userId === p.id && x.competencyId === c.id);
        return { userId: p.id, name: p.name, state: (h?.state ?? 'none') as TrainingState, expiresOn: h?.expiresOn ?? null };
      });
      return {
        id: c.id, name: c.name,
        current: rows.filter(r => r.state === 'current').length,
        expiring: rows.filter(r => r.state === 'expiring').length,
        expired: rows.filter(r => r.state === 'expired').length,
        none: rows.filter(r => r.state === 'none').length,
        people: rows,
      };
    }),
    expiring: expiringSoon,
  };
}
