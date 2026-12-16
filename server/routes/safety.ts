// Health and safety: training, competencies, meetings, the emergency plan, location sharing,
// lone-worker timers, SOS and emergency broadcasts (build guide S1-S3). Mounted at /api/safety.
//   ...  /competencies            the farm's own list (S1); POST /competencies/examples adds the starting ones
//   POST /competencies/check      who on a job lacks a current competency it needs (warns, doesn't block)
//   ...  /training                training records per person, with certificate photos
//   ...  /meetings                safety meetings; actions become jobs
//   GET  /emergency-plan          the farm's plan (S2);  PUT to save it
//   ...  /location                location sharing (S3): the notice, opting in, and locations while clocked in
//   ...  /lone-worker             the lone-worker timer;  POST /sos;  ...  /alerts
//   GET  /on-site                 staff clocked in and visitors checked in;  POST /broadcast to all of them
// Owners and managers keep these records. Anyone on the farm can read the competency list, their
// own training, the meetings and the emergency plan.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sql } from 'drizzle-orm';
import { db } from '../db';
import { requireFarm, getFarmId, getUserId } from '../middleware/auth';
import { uploadAttachments } from '../middleware/upload';
import { getFarmRole, type FarmRole } from '../domain/farms';
import { MapError, rowsOf } from '../domain/farm-map';
import { saveAttachments, toApiAttachment } from '../domain/attachments';
import logger from '../config/logger';
import {
  JOB_CATEGORY_KEYS, addExampleCompetencies, addMeetingAction, competenciesForJob, competencyGaps, createCompetency, createMeeting,
  createTraining, deleteMeeting, deleteTraining, listCompetencies, listMeetings, listTraining, trainingExists, updateCompetency,
  updateMeeting, updateTraining,
} from '../domain/safety-training';
import { EMERGENCY_KEYS, getPlan, savePlan } from '../domain/emergency';
import { signOut } from '../domain/check-in';
import {
  broadcast, checkInOk, listAlerts, listBroadcasts, myLocationStatus, myTimer, onSite, optIn, optOut, recordLocation,
  resolveAlert, setLocationSettings, sos, startTimer, stopTimer,
} from '../domain/safety-live';

const router = Router();
router.use(requireFarm);

const uuid = z.string().uuid();
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-03-31');

export const route = (fn: (req: Request, res: Response) => Promise<unknown>, message: string) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof MapError) return res.status(error.status).json({ error: error.message });
      if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors[0]?.message ?? 'Invalid request' });
      if ((error as any)?.code === 'P0403') return res.status(404).json({ error: 'Not found' });
      if ((error as any)?.code === '23505') return res.status(409).json({ error: 'That name is already on the list' });
      if ((error as any)?.code === '23514') return res.status(400).json({ error: 'Check the values entered' });
      logger.error({ err: error }, message);
      res.status(500).json({ error: message });
    }
  };

const farm = (req: Request) => getFarmId(req)!;
const user = (req: Request) => getUserId(req)!;
const roleOf = (req: Request) => getFarmRole(user(req), farm(req));
const isManager = (role?: FarmRole) => role === 'owner' || role === 'manager';

async function managers(req: Request, res: Response, next: NextFunction) {
  try {
    if (!isManager(await roleOf(req))) return res.status(403).json({ error: 'Only owners and managers can change this' });
    next();
  } catch (error) {
    next(error);
  }
}

function withUploads(req: Request, res: Response, next: NextFunction) {
  uploadAttachments(req, res, (err: any) => (err ? res.status(400).json({ error: err.message }) : next()));
}

// The fields come as JSON in "data" when files are sent with them
const bodyOf = (req: Request) => (typeof req.body?.data === 'string' ? JSON.parse(req.body.data) : req.body);
const files = (req: Request) => (req.files as Express.Multer.File[] | undefined) ?? [];

// ===== Competencies =====

const competencyInput = z.object({
  name: z.string().trim().min(1, 'Give the competency a name').max(120),
  description: z.string().max(2000).nullish(),
  jobCategories: z.array(z.enum(JOB_CATEGORY_KEYS)).max(20).optional(),
});

router.get('/competencies', route(async (req, res) => {
  res.json(await listCompetencies(farm(req), { includeArchived: req.query.all === '1' }));
}, 'Failed to load competencies'));

router.post('/competencies', managers, route(async (req, res) => {
  res.status(201).json(await createCompetency(farm(req), competencyInput.parse(req.body)));
}, 'Failed to add competency'));

router.post('/competencies/examples', managers, route(async (req, res) => {
  res.status(201).json(await addExampleCompetencies(farm(req)));
}, 'Failed to add the examples'));

router.patch('/competencies/:id', managers, route(async (req, res) => {
  const input = competencyInput.partial().extend({ archived: z.boolean().optional() }).strict().parse(req.body);
  res.json(await updateCompetency(farm(req), uuid.parse(req.params.id), input));
}, 'Failed to update competency'));

// Who on a job would lack a current competency it needs. The job form asks before saving.
router.post('/competencies/check', route(async (req, res) => {
  const input = z.object({
    userIds: z.array(uuid).max(100),
    requiredCompetencyId: uuid.nullish(),
    category: z.string().max(100).nullish(),
  }).parse(req.body);
  const needed = await competenciesForJob(farm(req), input);
  res.json({ needed, gaps: await competencyGaps(farm(req), needed, input.userIds) });
}, 'Failed to check competencies'));

// ===== Training records =====

const trainingInput = z.object({
  userId: uuid,
  course: z.string().trim().min(1, 'Give the course or training a name').max(255),
  provider: z.string().max(255).nullish(),
  completedOn: isoDay,
  expiresOn: isoDay.nullish(),
  competencyId: uuid.nullish(),
  certificateNumber: z.string().max(100).nullish(),
  notes: z.string().max(4000).nullish(),
});

// Managers see everyone's; others see their own
router.get('/training', route(async (req, res) => {
  const mine = !isManager(await roleOf(req));
  const asked = typeof req.query.userId === 'string' ? uuid.parse(req.query.userId) : undefined;
  res.json(await listTraining(farm(req), { userId: mine ? user(req) : asked }));
}, 'Failed to load training records'));

router.post('/training', managers, withUploads, route(async (req, res) => {
  const created = await createTraining(farm(req), trainingInput.parse(bodyOf(req)));
  if (files(req).length) await saveAttachments(farm(req), 'training_record', created.id, files(req), user(req));
  res.status(201).json(created);
}, 'Failed to add training record'));

router.patch('/training/:id', managers, route(async (req, res) => {
  res.json(await updateTraining(farm(req), uuid.parse(req.params.id), trainingInput.omit({ userId: true }).partial().strict().parse(req.body)));
}, 'Failed to update training record'));

router.delete('/training/:id', managers, route(async (req, res) => {
  await deleteTraining(farm(req), uuid.parse(req.params.id));
  res.json({ ok: true });
}, 'Failed to delete training record'));

// A photo of the certificate (or any file)
router.post('/training/:id/files', managers, withUploads, route(async (req, res) => {
  const id = uuid.parse(req.params.id);
  if (!(await trainingExists(farm(req), id))) return res.status(404).json({ error: 'Training record not found' });
  if (files(req).length === 0) return res.status(400).json({ error: 'Attach a photo of the certificate' });
  const saved = await saveAttachments(farm(req), 'training_record', id, files(req), user(req));
  res.status(201).json(saved.map(toApiAttachment));
}, 'Failed to add the certificate'));

// ===== Safety meetings =====

const actionInput = z.object({
  title: z.string().trim().min(1, 'Say what needs doing').max(255),
  assignedTo: z.array(uuid).max(50).optional(),
  dueDate: isoDay.nullish(),
  notes: z.string().max(4000).nullish(),
});
const meetingInput = z.object({
  heldOn: isoDay,
  topics: z.string().trim().min(1, 'Say what was talked about').max(4000),
  notes: z.string().max(8000).nullish(),
  attendeeIds: z.array(uuid).max(200).optional(),
  otherAttendees: z.string().max(2000).nullish(),
  hazardIds: z.array(uuid).max(200).optional(),
});

router.get('/meetings', route(async (req, res) => {
  const from = typeof req.query.from === 'string' ? isoDay.parse(req.query.from) : undefined;
  const to = typeof req.query.to === 'string' ? isoDay.parse(req.query.to) : undefined;
  res.json(await listMeetings(farm(req), { from, to }));
}, 'Failed to load meetings'));

router.post('/meetings', managers, route(async (req, res) => {
  const input = meetingInput.extend({ actions: z.array(actionInput).max(50).optional() }).parse(req.body);
  const { actions, ...meeting } = input;
  res.status(201).json(await createMeeting(farm(req), user(req), meeting, actions));
}, 'Failed to save meeting'));

router.patch('/meetings/:id', managers, route(async (req, res) => {
  res.json(await updateMeeting(farm(req), uuid.parse(req.params.id), meetingInput.partial().strict().parse(req.body)));
}, 'Failed to update meeting'));

router.delete('/meetings/:id', managers, route(async (req, res) => {
  await deleteMeeting(farm(req), uuid.parse(req.params.id));
  res.json({ ok: true });
}, 'Failed to delete meeting'));

router.post('/meetings/:id/actions', managers, route(async (req, res) => {
  res.status(201).json(await addMeetingAction(farm(req), user(req), uuid.parse(req.params.id), actionInput.parse(req.body)));
}, 'Failed to add the action'));

// ===== Emergency plan (S2) =====
// ?farm= names the farm so a phone keeps each farm's copy apart when it saves it for no signal

router.get('/emergency-plan', route(async (req, res) => {
  if (typeof req.query.farm === 'string' && req.query.farm !== farm(req)) return res.status(409).json({ error: 'Switch to that farm first' });
  res.json(await getPlan(farm(req)));
}, 'Failed to load the emergency plan'));

const text = (max: number) => z.string().max(max).nullish();
router.put('/emergency-plan', managers, route(async (req, res) => {
  const input = z.object({
    contacts: z.array(z.object({ name: text(120), role: text(120), phone: text(40) })).max(30),
    procedures: z.record(z.enum(EMERGENCY_KEYS), z.string().max(4000).nullable()).default({}),
    medical: z.object({ name: text(200), address: text(300), phone: text(40), directions: text(1000), hours: text(200) }).default({}),
    notes: text(4000),
  }).parse(req.body);
  res.json(await savePlan(farm(req), user(req), input as any));
}, 'Failed to save the emergency plan'));

// ===== Location sharing, lone worker, SOS and broadcasts (S3) =====

async function owners(req: Request, res: Response, next: NextFunction) {
  try {
    if ((await roleOf(req)) !== 'owner') return res.status(403).json({ error: 'Only the farm owner can change this' });
    next();
  } catch (error) {
    next(error);
  }
}

const fix = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180), accuracyM: z.number().min(0).max(100000).nullish() });

router.get('/location', route(async (req, res) => {
  res.json(await myLocationStatus(farm(req), user(req), await roleOf(req)));
}, 'Failed to load location sharing'));

// The owner sets how long locations are kept, and turns sharing on for the farm
router.put('/location/settings', owners, route(async (req, res) => {
  const input = z.object({ enabled: z.boolean(), retentionDays: z.number().int().min(1).max(3650).nullable() }).parse(req.body);
  res.json(await setLocationSettings(farm(req), user(req), input));
}, 'Failed to save location sharing'));

router.post('/location/consent', route(async (req, res) => {
  const { noticeVersion } = z.object({ noticeVersion: z.string().min(1).max(40) }).parse(req.body);
  await optIn(farm(req), user(req), noticeVersion);
  res.json(await myLocationStatus(farm(req), user(req), await roleOf(req)));
}, 'Failed to turn on sharing'));

router.delete('/location/consent', route(async (req, res) => {
  await optOut(farm(req), user(req));
  res.json(await myLocationStatus(farm(req), user(req), await roleOf(req)));
}, 'Failed to turn off sharing'));

router.post('/location', route(async (req, res) => {
  res.json(await recordLocation(farm(req), user(req), fix.parse(req.body)));
}, 'Failed to save the location'));

router.get('/lone-worker', route(async (req, res) => {
  res.json(await myTimer(farm(req), user(req)));
}, 'Failed to load the timer'));

router.post('/lone-worker/start', route(async (req, res) => {
  const { intervalMinutes } = z.object({ intervalMinutes: z.number().int().min(5).max(720) }).parse(req.body);
  res.json(await startTimer(farm(req), user(req), intervalMinutes));
}, 'Failed to start the timer'));

router.post('/lone-worker/ok', route(async (req, res) => {
  res.json(await checkInOk(farm(req), user(req)));
}, 'Failed to check in'));

router.post('/lone-worker/stop', route(async (req, res) => {
  await stopTimer(farm(req), user(req));
  res.json(await myTimer(farm(req), user(req)));
}, 'Failed to stop the timer'));

// Anyone on the farm can send an SOS, with where they are if their phone can tell
router.post('/sos', route(async (req, res) => {
  const input = z.object({ location: fix.nullish(), message: z.string().max(500).nullish() }).parse(req.body);
  res.status(201).json(await sos(farm(req), user(req), input.location ?? null, input.message?.trim() || null));
}, 'Failed to send the SOS'));

router.get('/alerts', managers, route(async (req, res) => {
  res.json(await listAlerts(farm(req)));
}, 'Failed to load alerts'));

router.post('/alerts/:id/resolve', managers, route(async (req, res) => {
  await resolveAlert(farm(req), user(req), uuid.parse(req.params.id));
  res.json({ ok: true });
}, 'Failed to update the alert'));

router.get('/on-site', managers, route(async (req, res) => {
  res.json(await onSite(farm(req)));
}, 'Failed to load who is on site'));

router.post('/broadcast', managers, route(async (req, res) => {
  const { message } = z.object({ message: z.string().trim().min(1, 'Write the message').max(480) }).parse(req.body);
  res.status(201).json(await broadcast(farm(req), user(req), message));
}, 'Failed to send the message'));

// A manager signs out a visitor who left without doing it
router.post('/visitors/:id/sign-out', managers, route(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const [row] = rowsOf(await db.execute(sql`SELECT id FROM visitor_sign_ins WHERE id = ${id} AND farm_id = ${farm(req)}`));
  if (!row) return res.status(404).json({ error: 'Check-in not found' });
  res.json(await signOut(id));
}, 'Failed to sign them out'));

router.get('/broadcasts', managers, route(async (req, res) => {
  res.json(await listBroadcasts(farm(req)));
}, 'Failed to load messages'));

export default router;
