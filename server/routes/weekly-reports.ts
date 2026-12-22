// The weekly farm report (build guide X5)
import { Router, type Request, type Response } from 'express';
import { getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import { MapError } from '../domain/farm-map';
import { farmToday } from '../domain/stock';
import { addDays } from '@shared/nait-rules';
import {
  emailOwners, emailSettings, listReports, mondayOf, saveReport, sendOn, setEmailSettings, setNote,
} from '../domain/weekly-report';

const router = Router();

function fail(res: Response, error: unknown, message: string) {
  if (error instanceof MapError) return res.status(error.status).json({ error: error.message });
  console.error(`${message}:`, error);
  res.status(500).json({ error: message });
}

async function allow(req: Request, res: Response, roles: string[]): Promise<boolean> {
  const role = await getFarmRole(getUserId(req)!, getFarmId(req)!).catch(() => undefined);
  if (role && roles.includes(role)) return true;
  res.status(403).json({ error: roles.length === 1 ? "Only the farm's owner can do that" : 'Only owners and managers can see the weekly report' });
  return false;
}
const MANAGERS = ['owner', 'manager'];
const OWNER = ['owner'];

// GET /api/weekly-reports - the saved weeks, newest first, and the email setting
router.get('/', async (req, res) => {
  try {
    if (!(await allow(req, res, MANAGERS))) return;
    const farmId = getFarmId(req)!;
    const [reports, settings, today] = await Promise.all([listReports(farmId), emailSettings(farmId), farmToday(farmId)]);
    res.json({ reports, ...settings, lastWeek: addDays(mondayOf(today), -7), thisWeek: mondayOf(today) });
  } catch (error) { fail(res, error, 'Could not load the weekly reports'); }
});

// POST /api/weekly-reports - { week: Monday, email?: boolean } builds (or rebuilds) that week's report
router.post('/', async (req, res) => {
  try {
    if (!(await allow(req, res, MANAGERS))) return;
    const farmId = getFarmId(req)!;
    const week = typeof req.body?.week === 'string' ? req.body.week : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week)) return res.status(400).json({ error: 'Give the week as its Monday, YYYY-MM-DD' });
    const row = await saveReport(farmId, week);
    const emailed = req.body?.email === true ? await emailOwners(farmId, row) : 0;
    res.status(201).json({ ...row, emailedTo: emailed });
  } catch (error) { fail(res, error, 'Could not build the report'); }
});

// PUT /api/weekly-reports/settings - { emailOwners: boolean }
router.put('/settings', async (req, res) => {
  try {
    if (!(await allow(req, res, OWNER))) return;
    res.json(await setEmailSettings(getFarmId(req)!, req.body?.emailOwners));
  } catch (error) { fail(res, error, 'Could not save the setting'); }
});

// PUT /api/weekly-reports/:id/note - { note }
router.put('/:id/note', async (req, res) => {
  try {
    if (!(await allow(req, res, OWNER))) return;
    res.json(await setNote(getFarmId(req)!, req.params.id, req.body?.note));
  } catch (error) { fail(res, error, 'Could not save the note'); }
});

// POST /api/weekly-reports/:id/send - { to: email } sends the report (with the note) on
router.post('/:id/send', async (req, res) => {
  try {
    if (!(await allow(req, res, OWNER))) return;
    res.json(await sendOn(getFarmId(req)!, getUserId(req)!, req.params.id, req.body?.to));
  } catch (error) { fail(res, error, 'Could not send the report'); }
});

export default router;
