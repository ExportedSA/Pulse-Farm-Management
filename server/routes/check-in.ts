// Visitor and contractor check-in (build guide S4). Public: visitors aren't Pulse users. Each
// request runs limited to the farm of the check-in code (or of the check-in) it names.
// Mounted at /api/visitor/checkin.
//   POST /locate                         farms whose boundary contains the phone's location
//   GET  /site/:code                     the farm, its hazards, paddocks, induction and emergency plan
//   POST /site/:code/hazards             hazards near the paddock they're going to
//   POST /site/:code/first-visit         whether they need the induction (by phone or email)
//   GET  /site/:code/files/:id           a file of the farm's induction
//   POST /site/:code                     check in
//   GET  /status/:signInId               still on site, sign-out reminder, emergency broadcasts
//   POST /signout/:signInId              sign out
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { systemDb, withFarmDb } from '../db';
import { sql } from 'drizzle-orm';
import { MapError, rowsOf } from '../domain/farm-map';
import { sendStoredFile } from '../services/fileStorage';
import logger from '../config/logger';
import {
  checkIn, farmsAt, hazardsFor, inductionFile, isFirstVisit, signOut, siteInfo, siteOf, visitorStatus, type Site,
} from '../domain/check-in';

const router = Router();
const uuid = z.string().uuid();

function fail(res: Response, error: unknown, message: string) {
  if (res.headersSent) return;
  if (error instanceof MapError) return res.status(error.status).json({ error: error.message });
  if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors[0]?.message ?? 'Check the details entered' });
  if ((error as any)?.code === 'P0403') return res.status(404).json({ error: 'Not found' });
  logger.error({ err: error }, message);
  res.status(500).json({ error: message });
}

/** Runs the handler limited to the farm of the code in the address */
const atSite = (handler: (req: Request, res: Response, site: Site) => Promise<unknown>, message: string) =>
  async (req: Request, res: Response) => {
    try {
      const site = await siteOf(String(req.params.code ?? ''));
      await withFarmDb(site.farmId, () => handler(req, res, site));
    } catch (error) {
      fail(res, error, message);
    }
  };

/** Runs the handler limited to the farm of the check-in in the address */
const atCheckIn = (handler: (req: Request, res: Response, signInId: string) => Promise<unknown>, message: string) =>
  async (req: Request, res: Response) => {
    try {
      const id = uuid.parse(req.params.signInId);
      const [row] = rowsOf(await systemDb.execute(sql`SELECT farm_id AS "farmId" FROM visitor_sign_ins WHERE id = ${id}`));
      if (!row) throw new MapError('Check-in not found', 404);
      await withFarmDb(row.farmId, () => handler(req, res, id));
    } catch (error) {
      fail(res, error, message);
    }
  };

const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

router.post('/locate', async (req, res) => {
  try {
    const { lat, lng } = point.parse(req.body);
    res.json({ farms: await farmsAt(lat, lng) });
  } catch (error) {
    fail(res, error, 'Failed to find the farm');
  }
});

router.get('/site/:code', atSite(async (_req, res, site) => {
  res.json(await siteInfo(site));
}, 'Failed to load the farm'));

router.post('/site/:code/hazards', atSite(async (req, res, site) => {
  const { pastureId } = z.object({ pastureId: uuid.nullish() }).parse(req.body);
  res.json(await hazardsFor(site.farmId, pastureId ?? null));
}, 'Failed to load the hazards'));

router.post('/site/:code/first-visit', atSite(async (req, res, site) => {
  const { phone, email } = z.object({ phone: z.string().max(40).nullish(), email: z.string().max(255).nullish() }).parse(req.body);
  res.json({ firstVisit: await isFirstVisit(site.farmId, phone, email) });
}, 'Failed to check'));

router.get('/site/:code/files/:id', atSite(async (req, res, site) => {
  const file = await inductionFile(site.farmId, uuid.parse(req.params.id));
  if (!file) return res.status(404).json({ error: 'File not found' });
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Disposition', `inline; filename="${file.fileName.replace(/["\\\r\n]/g, '')}"`);
  await sendStoredFile(file.storageKey, res, () => res.status(404).json({ error: 'File not found' }));
}, 'Failed to load the file'));

const opt = (max: number) => z.string().trim().max(max).nullish();
const checkInInput = z.object({
  name: z.string().trim().min(1, 'Give your name').max(255),
  company: opt(255),
  phone: opt(40),
  email: z.string().trim().email('Check the email address').max(255).nullish().or(z.literal('')),
  emergencyContact: opt(255),
  emergencyPhone: opt(40),
  purpose: z.string().trim().min(1, 'Say why you are here').max(100),
  hostPerson: opt(255),
  vehicleRegistration: opt(20),
  contractor: z.boolean().default(false),
  destinationPastureId: uuid.nullish(),
  destinationNote: opt(255),
  hazardIds: z.array(uuid).max(500).default([]),
  inductionCompleted: z.boolean().default(false),
  planShown: z.boolean().default(false),
  biosecurityAcknowledged: z.boolean().default(false),
  expectedOutAt: z.string().datetime({ offset: true }).nullish(),
  method: z.enum(['qr', 'location']).default('qr'),
  lat: z.number().min(-90).max(90).nullish(),
  lng: z.number().min(-180).max(180).nullish(),
  notes: opt(2000),
});

router.post('/site/:code', atSite(async (req, res, site) => {
  const input = checkInInput.parse(req.body);
  res.status(201).json(await checkIn(site, { ...input, email: input.email || null }));
}, 'Failed to check in'));

router.get('/status/:signInId', atCheckIn(async (_req, res, id) => {
  res.json(await visitorStatus(id));
}, 'Failed to load the check-in'));

router.post('/signout/:signInId', atCheckIn(async (_req, res, id) => {
  res.json(await signOut(id));
}, 'Failed to sign out'));

export default router;
