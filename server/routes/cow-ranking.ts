// Performance and cull ranking (build guide X4)
import { Router, type Request, type Response } from 'express';
import { getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import { MapError } from '../domain/farm-map';
import { rankingView, saveList, saveSettings } from '../domain/cow-ranking';

const router = Router();

function fail(res: Response, error: unknown, message: string) {
  if (error instanceof MapError) return res.status(error.status).json({ error: error.message });
  console.error(`${message}:`, error);
  res.status(500).json({ error: message });
}

async function managersOnly(req: Request, res: Response): Promise<boolean> {
  const role = await getFarmRole(getUserId(req)!, getFarmId(req)!).catch(() => undefined);
  if (role === 'owner' || role === 'manager') return true;
  res.status(403).json({ error: 'Only owners and managers can change the ranking or the cull list' });
  return false;
}

// GET /api/cow-ranking?day=YYYY-MM-DD - the season's cow records, weightings and saved list
router.get('/', async (req, res) => {
  try {
    res.json(await rankingView(getFarmId(req)!, typeof req.query.day === 'string' ? req.query.day : undefined));
  } catch (error) { fail(res, error, 'Could not load the ranking'); }
});

// PUT /api/cow-ranking/settings - { weights, cullPercent }
router.put('/settings', async (req, res) => {
  try {
    if (!(await managersOnly(req, res))) return;
    res.json(await saveSettings(getFarmId(req)!, getUserId(req)!, req.body ?? {}));
  } catch (error) { fail(res, error, 'Could not save the weightings'); }
});

// POST /api/cow-ranking/list - { day?, weights, cullPercent, moved?: { animalId: 'keep' | 'cull' } }
router.post('/list', async (req, res) => {
  try {
    if (!(await managersOnly(req, res))) return;
    res.json(await saveList(getFarmId(req)!, getUserId(req)!, req.body ?? {}));
  } catch (error) { fail(res, error, 'Could not save the list'); }
});

export default router;
