// Land and pasture (build guide L1-L6).
//   GET  /api/land/targets                 the farmer's wedge targets;  PUT to set them
//   GET  /api/land/growth?season=          growth per paddock between walks, and the farm's average (L1)
//   GET  /api/land/wedge?asOf=             paddocks by cover against the target line (L1)
//   PATCH /api/land/stays/:id/covers       a mob stay's pre- and post-grazing covers
//   GET  /api/land/grazing-days?season=    days grazed and animal grazing days per ha (L2)
//   ...  /api/land/crops                   crop and regrassing plans, harvests and their jobs (L3)
//   GET  /api/land/nutrients?season=       N, P, K and S per paddock (L4); /nutrients.csv to export
//   ...  /api/land/soil-tests              soil tests, trends and import (L5)
//   GET  /api/land/feed-budget/settings    intakes and supplement DM;  PUT to set them
//   POST /api/land/feed-budget             a weekly budget (L6)
// Anyone on the farm can read these and record a stay's covers; owners and managers change the rest.
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireFarm, getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import logger from '../config/logger';
import { CROP_JOB_KINDS, stayCovers } from '@shared/land';
import {
  LandError, feedBudget, getFeedBudgetSettings, getTargets, grazingDaysReport, growthReport, nutrientCsv, nutrientReport,
  seasonOfDay, setFeedBudgetSettings, setStayCovers, setTargets, wedge,
} from '../domain/land';
import {
  addCropJob, addHarvest, cancelCrop, createCrop, deleteHarvest, finishCrop, linkCropJob, listCrops, sowCrop, unlinkCropJob, updateCrop,
} from '../domain/crops';
import { createSoilTest, deleteSoilTest, importSoilTests, listSoilTests, previewFile, soilTrends } from '../domain/soil-tests';
import { farmToday } from '../domain/stock';

const uuid = z.string().uuid();
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2027-03-31');
const seasonParam = z.string().regex(/^\d{4}\/\d{2}$/, 'Season must look like 2026/27');

const route = (fn: (req: Request, res: Response) => Promise<unknown>, message: string) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof LandError) return res.status(error.status).json({ error: error.message });
      if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors[0]?.message ?? 'Invalid request' });
      if ((error as any)?.code === 'P0403') return res.status(404).json({ error: 'Not found' });
      if ((error as any)?.code === '23505') return res.status(409).json({ error: 'This paddock already has a crop in the ground' });
      if ((error as any)?.code === '23514') return res.status(400).json({ error: 'Check the values entered' });
      logger.error({ err: error }, message);
      res.status(500).json({ error: message });
    }
  };

async function canEdit(req: Request, res: Response, next: NextFunction) {
  try {
    const role = await getFarmRole(getUserId(req)!, getFarmId(req)!);
    if (role !== 'owner' && role !== 'manager') return res.status(403).json({ error: 'Only owners and managers can change this' });
    next();
  } catch (error) {
    next(error);
  }
}

const farm = (req: Request) => getFarmId(req)!;
const user = (req: Request) => getUserId(req)!;
async function season(req: Request) {
  return req.query.season ? seasonParam.parse(req.query.season) : seasonOfDay(await farmToday(farm(req)));
}

export const landRouter = Router();
landRouter.use(requireFarm);

// ----- L1 -----
landRouter.get('/targets', route(async (req, res) => { res.json({ targets: await getTargets(farm(req)) }); }, 'Failed to load the targets'));
landRouter.put('/targets', canEdit, route(async (req, res) => { res.json({ targets: await setTargets(farm(req), req.body) }); }, 'Failed to save the targets'));
landRouter.get('/growth', route(async (req, res) => { res.json(await growthReport(farm(req), await season(req))); }, 'Failed to work out growth'));
landRouter.get('/wedge', route(async (req, res) => {
  res.json(await wedge(farm(req), req.query.asOf ? isoDay.parse(req.query.asOf) : undefined));
}, 'Failed to make the wedge'));
landRouter.patch('/stays/:id/covers', route(async (req, res) => {
  res.json(await setStayCovers(farm(req), uuid.parse(req.params.id), stayCovers.parse(req.body ?? {})));
}, 'Failed to save the covers'));

// ----- L2 -----
landRouter.get('/grazing-days', route(async (req, res) => { res.json(await grazingDaysReport(farm(req), await season(req))); }, 'Failed to work out grazing days'));

// ----- L3 -----
landRouter.get('/crops', route(async (req, res) => { res.json(await listCrops(farm(req))); }, 'Failed to load crops'));
landRouter.post('/crops', canEdit, route(async (req, res) => { res.status(201).json(await createCrop(farm(req), user(req), req.body ?? {})); }, 'Failed to plan the crop'));
landRouter.patch('/crops/:id', canEdit, route(async (req, res) => { res.json(await updateCrop(farm(req), uuid.parse(req.params.id), req.body ?? {})); }, 'Failed to save the crop'));
landRouter.post('/crops/:id/sow', canEdit, route(async (req, res) => {
  res.json(await sowCrop(farm(req), uuid.parse(req.params.id), isoDay.parse(req.body?.sownOn)));
}, 'Failed to record the sowing'));
landRouter.post('/crops/:id/harvests', canEdit, route(async (req, res) => {
  res.status(201).json(await addHarvest(farm(req), user(req), uuid.parse(req.params.id), req.body ?? {}));
}, 'Failed to record the harvest'));
landRouter.delete('/harvests/:id', canEdit, route(async (req, res) => { await deleteHarvest(farm(req), uuid.parse(req.params.id)); res.json({ ok: true }); }, 'Failed to delete the harvest'));
landRouter.post('/crops/:id/finish', canEdit, route(async (req, res) => {
  res.json(await finishCrop(farm(req), uuid.parse(req.params.id), isoDay.parse(req.body?.returnedOn)));
}, 'Failed to finish the crop'));
landRouter.post('/crops/:id/cancel', canEdit, route(async (req, res) => { res.json(await cancelCrop(farm(req), uuid.parse(req.params.id))); }, 'Failed to cancel the crop'));
landRouter.post('/crops/:id/jobs', canEdit, route(async (req, res) => {
  const body = z.object({ kind: z.enum(CROP_JOB_KINDS), dueDate: isoDay, note: z.string().max(2000).nullish() }).parse(req.body ?? {});
  res.status(201).json(await addCropJob(farm(req), user(req), uuid.parse(req.params.id), body));
}, 'Failed to make the job'));
landRouter.put('/crops/:id/jobs/:jobId', canEdit, route(async (req, res) => {
  res.json(await linkCropJob(farm(req), uuid.parse(req.params.id), uuid.parse(req.params.jobId)));
}, 'Failed to link the job'));
landRouter.delete('/crops/:id/jobs/:jobId', canEdit, route(async (req, res) => {
  await unlinkCropJob(farm(req), uuid.parse(req.params.id), uuid.parse(req.params.jobId)); res.json({ ok: true });
}, 'Failed to unlink the job'));

// ----- L4 -----
landRouter.get('/nutrients', route(async (req, res) => { res.json(await nutrientReport(farm(req), await season(req))); }, 'Failed to work out nutrients'));
landRouter.get('/nutrients.csv', route(async (req, res) => {
  const report = await nutrientReport(farm(req), await season(req));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="paddock-nutrients-${report.season.replace('/', '-')}.csv"`);
  res.send(nutrientCsv(report));
}, 'Failed to export nutrients'));

// ----- L5 -----
landRouter.get('/soil-tests', route(async (req, res) => {
  const [tests, trends] = await Promise.all([listSoilTests(farm(req)), soilTrends(farm(req))]);
  res.json({ tests, trends });
}, 'Failed to load soil tests'));
landRouter.post('/soil-tests', canEdit, route(async (req, res) => { res.status(201).json(await createSoilTest(farm(req), user(req), req.body ?? {})); }, 'Failed to save the soil test'));
landRouter.delete('/soil-tests/:id', canEdit, route(async (req, res) => { await deleteSoilTest(farm(req), uuid.parse(req.params.id)); res.json({ ok: true }); }, 'Failed to delete the soil test'));
landRouter.post('/soil-tests/import/preview', canEdit, route(async (req, res) => {
  res.json(previewFile(z.object({ text: z.string().min(1, 'The file is empty').max(5_000_000) }).parse(req.body ?? {}).text));
}, 'Failed to read the file'));
landRouter.post('/soil-tests/import', canEdit, route(async (req, res) => {
  const result = await importSoilTests(farm(req), user(req), req.body ?? {}, req.query.commit === '1');
  res.status(result.problems.length ? 422 : result.saved ? 201 : 200).json(result);
}, 'Failed to import the file'));

// ----- L6 -----
landRouter.get('/feed-budget/settings', route(async (req, res) => { res.json(await getFeedBudgetSettings(farm(req))); }, 'Failed to load the feed budget'));
landRouter.put('/feed-budget/settings', canEdit, route(async (req, res) => { res.json(await setFeedBudgetSettings(farm(req), req.body ?? {})); }, 'Failed to save the feed budget'));
landRouter.post('/feed-budget', route(async (req, res) => { res.json(await feedBudget(farm(req), req.body ?? {})); }, 'Failed to work out the feed budget'));
