// Farm environment plan / freshwater farm plan (build guide C4).
//   GET  /api/farm-plans/templates        every region's template: who issues it and what applies there
//   GET  /api/farm-plans/templates/:key   one template in full
//   GET  /api/farm-plans                  the farm's current plan, built from the map and records (or null)
//   POST /api/farm-plans                  start a plan from a region's template
//   ...  units, answers, actions, jobs, export (PDF and ZIP)
// Anyone on the farm can read the plan; owners and managers change it.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { requireFarm, getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import { db } from '../db';
import { farms } from '@shared/schema';
import logger from '../config/logger';
import { ACTION_STATES, PLAN_STATUSES } from '@shared/farm-plan';
import { templateFor, templateSummaries } from '../domain/farm-plan-templates';
import {
  FarmPlanError, addAction, addUnit, adoptTemplateVersion, archivedPlans, createPlan, deleteAction, deleteUnit,
  makeActionJob, planView, setAnswer, updateAction, updatePlan, updateUnit,
} from '../domain/farm-plan';
import { planFileName, planPdf, planZip } from '../domain/farm-plan-files';

const uuid = z.string().uuid();
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-03-31');

const route = (fn: (req: Request, res: Response) => Promise<unknown>, message: string) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof FarmPlanError) return res.status(error.status).json({ error: error.message });
      if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors[0]?.message ?? 'Invalid request' });
      if ((error as any)?.code === 'P0403') return res.status(404).json({ error: 'Not found' });
      if ((error as any)?.code === '23505') return res.status(409).json({ error: 'This farm already has a farm plan' });
      logger.error({ err: error }, message);
      res.status(500).json({ error: message });
    }
  };

async function canEdit(req: Request, res: Response, next: NextFunction) {
  try {
    const role = await getFarmRole(getUserId(req)!, getFarmId(req)!);
    if (role !== 'owner' && role !== 'manager') return res.status(403).json({ error: 'Only owners and managers can change the farm plan' });
    next();
  } catch (error) {
    next(error);
  }
}

const unitBody = z.object({
  name: z.string().trim().min(1, 'Give the land unit a name').max(120),
  pastureIds: z.array(uuid).max(500).default([]),
  landUse: z.string().max(120).nullish(),
  irrigated: z.boolean().optional(),
  winterGrazing: z.boolean().optional(),
  effluent: z.boolean().optional(),
  risks: z.record(z.string(), z.string()).optional(),
  strengths: z.string().max(4000).nullish(),
  weaknesses: z.string().max(4000).nullish(),
  notes: z.string().max(4000).nullish(),
});

const actionBody = z.object({
  text: z.string().trim().min(1, 'Say what the action is').max(500),
  areaKey: z.string().max(40).nullish(),
  targetCode: z.string().max(20).nullish(),
  category: z.string().max(40).nullish(),
  existing: z.boolean().optional(),
  unitIds: z.array(uuid).max(100).optional(),
  mapFeatureId: uuid.nullish(),
  dueDate: isoDay.nullish(),
  notes: z.string().max(4000).nullish(),
  state: z.enum(ACTION_STATES).optional(),
});

export const farmPlanRouter = Router();
farmPlanRouter.use(requireFarm);

farmPlanRouter.get('/templates', route(async (_req, res) => {
  res.json({ templates: templateSummaries() });
}, 'Failed to load the templates'));

farmPlanRouter.get('/templates/:key', route(async (req, res) => {
  const t = templateFor(z.string().max(40).parse(req.params.key));
  if (!t) throw new FarmPlanError('No such template', 404);
  res.json(t);
}, 'Failed to load the template'));

farmPlanRouter.get('/', route(async (req, res) => {
  const farmId = getFarmId(req)!;
  const [view, archived, role] = await Promise.all([planView(farmId), archivedPlans(farmId), getFarmRole(getUserId(req)!, farmId)]);
  res.json({ plan: view, archived, canEdit: role === 'owner' || role === 'manager' });
}, 'Failed to load the farm plan'));

farmPlanRouter.get('/:id', route(async (req, res) => {
  const view = await planView(getFarmId(req)!, uuid.parse(req.params.id));
  if (!view) throw new FarmPlanError('Farm plan not found', 404);
  res.json({ plan: view });
}, 'Failed to load the farm plan'));

farmPlanRouter.get('/:id/export/:kind', route(async (req, res) => {
  const kind = z.enum(['pdf', 'zip']).parse(req.params.kind);
  const farmId = getFarmId(req)!;
  const view = await planView(farmId, uuid.parse(req.params.id));
  if (!view) throw new FarmPlanError('Farm plan not found', 404);
  const [farm] = await db.select({ name: farms.name }).from(farms).where(eq(farms.id, farmId));
  const farmName = farm?.name ?? 'Farm';
  res.setHeader('Content-Type', kind === 'pdf' ? 'application/pdf' : 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${planFileName(view, farmName, kind)}"`);
  res.send(kind === 'pdf' ? planPdf(view, farmName) : await planZip(view, farmName));
}, 'Failed to export the farm plan'));

// ----- Changes: owners and managers -----

farmPlanRouter.post('/', canEdit, route(async (req, res) => {
  const body = z.object({ templateKey: z.string().min(1, 'Choose your region').max(40), name: z.string().max(200).nullish() }).parse(req.body ?? {});
  res.status(201).json({ id: await createPlan(getFarmId(req)!, getUserId(req)!, body) });
}, 'Failed to start the farm plan'));

farmPlanRouter.patch('/:id', canEdit, route(async (req, res) => {
  const body = z.object({
    name: z.string().max(200).optional(),
    status: z.enum(PLAN_STATUSES).optional(),
    details: z.record(z.string(), z.string().max(4000)).optional(),
    areas: z.array(z.string().max(40)).max(50).optional(),
  }).parse(req.body ?? {});
  await updatePlan(getFarmId(req)!, uuid.parse(req.params.id), body);
  res.json({ ok: true });
}, 'Failed to save the farm plan'));

farmPlanRouter.post('/:id/adopt-template', canEdit, route(async (req, res) => {
  await adoptTemplateVersion(getFarmId(req)!, uuid.parse(req.params.id));
  res.json({ ok: true });
}, 'Failed to update the template version'));

farmPlanRouter.put('/:id/answers', canEdit, route(async (req, res) => {
  const body = z.object({
    areaKey: z.string().min(1).max(40), targetCode: z.string().min(1).max(20),
    practices: z.array(z.string().max(2000)).max(100), notes: z.string().max(4000).nullish(),
  }).parse(req.body ?? {});
  await setAnswer(getFarmId(req)!, uuid.parse(req.params.id), body);
  res.json({ ok: true });
}, 'Failed to save'));

farmPlanRouter.post('/:id/units', canEdit, route(async (req, res) => {
  res.status(201).json({ id: await addUnit(getFarmId(req)!, uuid.parse(req.params.id), unitBody.parse(req.body ?? {})) });
}, 'Failed to add the land unit'));

farmPlanRouter.patch('/units/:unitId', canEdit, route(async (req, res) => {
  await updateUnit(getFarmId(req)!, uuid.parse(req.params.unitId), unitBody.partial().parse(req.body ?? {}));
  res.json({ ok: true });
}, 'Failed to save the land unit'));

farmPlanRouter.delete('/units/:unitId', canEdit, route(async (req, res) => {
  await deleteUnit(getFarmId(req)!, uuid.parse(req.params.unitId));
  res.json({ ok: true });
}, 'Failed to remove the land unit'));

farmPlanRouter.post('/:id/actions', canEdit, route(async (req, res) => {
  const body = actionBody.extend({ makeJob: z.boolean().optional() }).parse(req.body ?? {});
  res.status(201).json({ id: await addAction(getFarmId(req)!, getUserId(req)!, uuid.parse(req.params.id), body) });
}, 'Failed to add the action'));

farmPlanRouter.patch('/actions/:actionId', canEdit, route(async (req, res) => {
  await updateAction(getFarmId(req)!, uuid.parse(req.params.actionId), actionBody.partial().parse(req.body ?? {}));
  res.json({ ok: true });
}, 'Failed to save the action'));

farmPlanRouter.delete('/actions/:actionId', canEdit, route(async (req, res) => {
  await deleteAction(getFarmId(req)!, uuid.parse(req.params.actionId));
  res.json({ ok: true });
}, 'Failed to remove the action'));

farmPlanRouter.post('/actions/:actionId/job', canEdit, route(async (req, res) => {
  res.status(201).json({ jobId: await makeActionJob(getFarmId(req)!, getUserId(req)!, uuid.parse(req.params.actionId)) });
}, 'Failed to make the job'));
