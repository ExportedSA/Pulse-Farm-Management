// Satellite pasture layer (build guide X2)
import { Router, type Request, type Response } from 'express';
import { getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import { MapError } from '../domain/farm-map';
import { refreshSatellite, satelliteView, setSatelliteEnabled } from '../domain/satellite';

const router = Router();

function fail(res: Response, error: unknown, message: string) {
  if (error instanceof MapError) return res.status(error.status).json({ error: error.message });
  console.error(`${message}:`, error);
  res.status(500).json({ error: message });
}

async function allow(req: Request, res: Response, roles: string[], message: string): Promise<boolean> {
  const role = await getFarmRole(getUserId(req)!, getFarmId(req)!).catch(() => undefined);
  if (role && roles.includes(role)) return true;
  res.status(403).json({ error: message });
  return false;
}

// GET /api/satellite - each paddock's newest clear image, the calibration against the walks, the estimates
router.get('/', async (req, res) => {
  try {
    if (!(await allow(req, res, ['owner', 'manager', 'worker'], 'Only farm staff can see the satellite layer'))) return;
    res.json(await satelliteView(getFarmId(req)!));
  } catch (error) { fail(res, error, 'Could not load the satellite layer'); }
});

// PUT /api/satellite/settings - { enabled } (owner)
router.put('/settings', async (req, res) => {
  try {
    if (!(await allow(req, res, ['owner'], "Only the farm's owner can turn satellite imagery on or off"))) return;
    res.json(await setSatelliteEnabled(getFarmId(req)!, req.body?.enabled));
  } catch (error) { fail(res, error, 'Could not save the setting'); }
});

// POST /api/satellite/refresh - look for new images now (owner or manager)
router.post('/refresh', async (req, res) => {
  try {
    if (!(await allow(req, res, ['owner', 'manager'], 'Only owners and managers can fetch new images'))) return;
    const days = Math.min(Math.max(Number(req.body?.days) || 60, 1), 365);
    res.json(await refreshSatellite(getFarmId(req)!, { days }));
  } catch (error) { fail(res, error, 'Could not fetch satellite images'); }
});

export default router;
