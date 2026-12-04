import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireFarm, getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import logger from '../config/logger';
import { MobMoveError, mobHistory, mobsOnMap, moveMob, paddockGrazing, undoMove } from '../domain/mob-moves';

// /api/mob-moves - moving mobs between paddocks, and the grazing history that builds (build guide A4).
// Everyone on the farm can see it; the farm's staff (owners, managers, workers) move mobs.
const router = Router();
router.use(requireFarm);

const uuid = z.string().uuid();

async function requireStaff(req: Request) {
  const role = await getFarmRole(getUserId(req)!, getFarmId(req)!);
  if (role !== 'owner' && role !== 'manager' && role !== 'worker') throw new MobMoveError("Only the farm's staff can move mobs", 403);
}

const route = (fn: (req: Request, res: Response) => Promise<unknown>, message: string) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof MobMoveError) return res.status(error.status).json({ error: error.message });
      if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors[0]?.message ?? 'Invalid request', details: error.errors });
      // The database refuses a paddock or mob of another farm
      if ((error as any)?.code === 'P0403') return res.status(404).json({ error: 'Not found' });
      logger.error({ err: error }, message);
      res.status(500).json({ error: message });
    }
  };

// GET /api/mob-moves - the farm's mobs, where each is now and since when
router.get('/', route(async (req, res) => {
  res.json(await mobsOnMap(getFarmId(req)!));
}, 'Failed to load mobs'));

// GET /api/mob-moves/paddocks/:id - a paddock's grazing record
router.get('/paddocks/:id', route(async (req, res) => {
  res.json(await paddockGrazing(getFarmId(req)!, uuid.parse(req.params.id)));
}, 'Failed to load the grazing record'));

// GET /api/mob-moves/:id/history - a mob's paddocks, latest first
router.get('/:id/history', route(async (req, res) => {
  res.json(await mobHistory(getFarmId(req)!, uuid.parse(req.params.id)));
}, 'Failed to load the mob’s history'));

// POST /api/mob-moves/:id/move - move a mob into a paddock (movedAt: when, if not now)
router.post('/:id/move', route(async (req, res) => {
  await requireStaff(req);
  const body = z.object({
    toPastureId: uuid,
    movedAt: z.string().datetime({ offset: true }).optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
  }).parse(req.body ?? {});
  const result = await moveMob(getFarmId(req)!, getUserId(req)!, uuid.parse(req.params.id), body);
  res.status(201).json(result);
}, 'Failed to move the mob'));

// DELETE /api/mob-moves/stays/:id - undo a mob's last move
router.delete('/stays/:id', route(async (req, res) => {
  await requireStaff(req);
  res.json(await undoMove(getFarmId(req)!, uuid.parse(req.params.id)));
}, 'Failed to undo the move'));

export default router;
