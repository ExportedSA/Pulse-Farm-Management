// /api/nait - what the farm owes NAIT, with due dates, NAIT's tag files and "marked sent" with
// NAIT's reference (build guide C1, server/domain/nait.ts). Pulse doesn't send to NAIT itself yet:
// that waits for OSPRI's API access. (This replaced a simulator that marked actions done after a
// timer without sending anything.)
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireFarm, getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import logger from '../config/logger';
import {
  NaitError, exportNait, exportedBatch, markSent, naitQueueView, naitRules, queueRegistrations, rulesWithSources,
  saveNaitRules, setResponsible, tagFileCsv, unmarkSent,
} from '../domain/nait';
import { storage } from '../storage';

const router = Router();
router.use(requireFarm);

const uuid = z.string().uuid();
const ids = z.array(uuid).min(1, 'Choose at least one').max(2000);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-05');
const days = z.number().int().min(0).max(3650).nullable();

async function requireRole(req: Request, roles: string[], what: string) {
  const role = await getFarmRole(getUserId(req)!, getFarmId(req)!);
  if (!role || !roles.includes(role)) throw new NaitError(`Only ${what}`, 403);
}
const managers = (req: Request) => requireRole(req, ['owner', 'manager'], 'owners and managers can do that');

const route = (fn: (req: Request, res: Response) => Promise<unknown>, message: string) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof NaitError) return res.status(error.status).json({ error: error.message, details: error.details });
      if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors[0]?.message ?? 'Invalid request', details: error.errors });
      if ((error as any)?.code === 'P0403') return res.status(404).json({ error: 'Not found' });
      logger.error({ err: error }, message);
      res.status(500).json({ error: message });
    }
  };

// GET /api/nait/queue - every action, due dates, the rules and where each comes from
router.get('/queue', route(async (req, res) => {
  res.json(await naitQueueView(getFarmId(req)!));
}, 'Failed to load the NAIT queue'));

// GET /api/nait/rules, PUT /api/nait/rules - the farm's deadlines (owners and managers change them)
router.get('/rules', route(async (req, res) => {
  res.json(rulesWithSources(await naitRules(getFarmId(req)!)));
}, 'Failed to load the NAIT rules'));

router.put('/rules', route(async (req, res) => {
  await managers(req);
  const body = z.object({
    tagWithinDaysOfBirth: days.optional(),
    registerWithinDaysOfTagging: days.optional(),
    movementDaysAfter: days.optional(),
    deathWithinDays: days.optional(),
    processorRecordsWorks: z.boolean().optional(),
    trackFrom: day.nullable().optional(),
  }).strict().parse(req.body ?? {});
  res.json(rulesWithSources(await saveNaitRules(getFarmId(req)!, body)));
}, 'Failed to save the NAIT rules'));

// POST /api/nait/exports - NAIT's tag files for the chosen actions
router.post('/exports', route(async (req, res) => {
  await managers(req);
  const body = z.object({ ids }).parse(req.body ?? {});
  res.status(201).json(await exportNait(getFarmId(req)!, body.ids));
}, 'Failed to make the NAIT files'));

// GET /api/nait/exports/:batchId - the files again; ?group=n&format=csv downloads one
router.get('/exports/:batchId', route(async (req, res) => {
  const batch = await exportedBatch(getFarmId(req)!, uuid.parse(req.params.batchId));
  if (req.query.format === 'csv') {
    const n = z.coerce.number().int().min(1).parse(req.query.group);
    const group = batch.groups[n - 1];
    if (!group) throw new NaitError('File not found', 404);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${group.fileName}"`);
    return res.send(tagFileCsv(group.rfids));
  }
  res.json(batch);
}, 'Failed to load the NAIT files'));

// POST /api/nait/sent - done in NAIT, with NAIT's reference
router.post('/sent', route(async (req, res) => {
  await managers(req);
  const body = z.object({
    ids,
    confirmation: z.string().trim().min(1, 'Enter NAIT’s reference for it').max(200),
    sentOn: day.nullable().optional(),
  }).parse(req.body ?? {});
  res.json(await markSent(getFarmId(req)!, getUserId(req)!, body.ids, body.confirmation, body.sentOn));
}, 'Failed to mark the NAIT actions sent'));

// POST /api/nait/queue/:id/unsend - marked sent by mistake
router.post('/queue/:id/unsend', route(async (req, res) => {
  await managers(req);
  await unmarkSent(getFarmId(req)!, uuid.parse(req.params.id));
  res.json({ ok: true });
}, 'Failed to undo'));

// POST /api/nait/responsible - who looks after these actions (they're alerted when one is overdue)
router.post('/responsible', route(async (req, res) => {
  await managers(req);
  const body = z.object({ ids, userId: uuid.nullable() }).parse(req.body ?? {});
  await setResponsible(getFarmId(req)!, body.ids, body.userId);
  res.json({ ok: true });
}, 'Failed to set who is responsible'));

// POST /api/nait/register - register chosen animals (e.g. calves born before Pulse started tracking)
router.post('/register', route(async (req, res) => {
  await managers(req);
  const body = z.object({ animalIds: ids }).parse(req.body ?? {});
  res.status(201).json(await queueRegistrations(getFarmId(req)!, getUserId(req)!, body.animalIds));
}, 'Failed to queue the registrations'));

// GET /api/nait/unregistered - animals on the farm Pulse hasn't recorded as registered
router.get('/unregistered', route(async (_req, res) => {
  const [herd, records] = await Promise.all([storage.getAnimals(), storage.getNaitRecords()]);
  const registered = new Set(records.filter(r => r.status === 'registered').map(r => r.animalId));
  res.json(herd.filter(a => a.status === 'active' && !registered.has(a.id)));
}, 'Failed to load unregistered animals'));

// GET /api/nait/records - Pulse's record of each animal's registration
router.get('/records', route(async (_req, res) => {
  res.json(await storage.getNaitRecords());
}, 'Failed to load NAIT records'));

export default router;
