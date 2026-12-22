import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireFarm, getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import logger from '../config/logger';
import {
  AnimalEventError, ARRIVAL_KINDS, DEATH_CAUSES, DEPARTURE_KINDS, recordArrival, recordDeparture, resolveAnimals,
} from '../domain/animal-events';

// /api/animal-events - animals arriving and leaving, one save per event (build guide A2).
// Owners and managers record sales, purchases, transfers and trips to the works; the farm's
// workers can record a death too.
const router = Router();
router.use(requireFarm);

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-12-04');
const text = (max: number) => z.string().trim().max(max).optional().nullable();

async function requireRole(req: Request, roles: string[], what: string) {
  const role = await getFarmRole(getUserId(req)!, getFarmId(req)!);
  if (!role || !roles.includes(role)) throw new AnimalEventError(`Only ${what}`, 403);
}

const route = (fn: (req: Request, res: Response) => Promise<unknown>, message: string) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof AnimalEventError) return res.status(error.status).json({ error: error.message, details: error.details });
      if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors[0]?.message ?? 'Invalid request', details: error.errors });
      if ((error as any)?.code === 'P0403') return res.status(404).json({ error: 'Not found' });
      logger.error({ err: error }, message);
      res.status(500).json({ error: message });
    }
  };

// POST /api/animal-events/resolve - the animals for a group, typed cow numbers or scanned tags
router.post('/resolve', route(async (req, res) => {
  const body = z.object({
    groupId: uuid.optional().nullable(),
    numbers: z.array(z.string().trim().min(1).max(50)).max(2000).optional(),
    includeGone: z.boolean().optional(),
  }).parse(req.body ?? {});
  res.json(await resolveAnimals(getFarmId(req)!, body));
}, 'Failed to find the animals'));

// POST /api/animal-events/departures - sold, sent to the works, died or transferred out
router.post('/departures', route(async (req, res) => {
  const body = z.object({
    kind: z.enum(Object.keys(DEPARTURE_KINDS) as [keyof typeof DEPARTURE_KINDS]),
    date: day,
    animalIds: z.array(uuid).min(1, 'Choose the animals').max(2000),
    otherParty: text(255),
    otherPartyNait: text(50),
    asdNumber: text(50),
    cause: z.enum(DEATH_CAUSES).optional().nullable(),
    causeDetails: text(500),
    notes: text(1000),
  }).parse(req.body ?? {});
  if (body.kind === 'death') await requireRole(req, ['owner', 'manager', 'worker'], "the farm's staff can record a death");
  else await requireRole(req, ['owner', 'manager'], 'owners and managers can record animals leaving');
  res.status(201).json(await recordDeparture(getFarmId(req)!, getUserId(req)!, body));
}, 'Failed to record the animals leaving'));

// POST /api/animal-events/arrivals - bought, or arrived from another property
router.post('/arrivals', route(async (req, res) => {
  await requireRole(req, ['owner', 'manager'], 'owners and managers can record animals arriving');
  const body = z.object({
    kind: z.enum(Object.keys(ARRIVAL_KINDS) as [keyof typeof ARRIVAL_KINDS]),
    date: day,
    otherParty: text(255),
    otherPartyNait: text(50),
    asdNumber: text(50),
    notes: text(1000),
    animals: z.array(z.object({
      visualId: text(50), eid: text(50), lifetimeId: text(50),
      sex: z.enum(['female', 'male']).optional().nullable(),
      dateOfBirth: text(10), breed: text(100), stockClass: text(80),
    })).min(1, 'Add the animals').max(2000),
  }).parse(req.body ?? {});
  res.status(201).json(await recordArrival(getFarmId(req)!, getUserId(req)!, body));
}, 'Failed to record the animals arriving'));

export default router;
