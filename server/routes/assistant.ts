// Pulse's assistant (build guide X3): notes to draft records, and questions answered from the records.
// Off until the privacy wording is in Pulse and the owner turns it on. Farm staff use it; nothing is
// saved from a note until a person confirms the drafts.
import { Router, type Request, type Response } from 'express';
import { sql } from 'drizzle-orm';
import { db } from '../db';
import { getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import { MapError, rowsOf } from '../domain/farm-map';
import { ask, assistantStatus, draftRecords, saveDrafts, setAssistantEnabled } from '../domain/assistant';

const router = Router();
const STAFF = ['owner', 'manager', 'worker'];

function fail(res: Response, error: unknown, message: string) {
  if (error instanceof MapError) return res.status(error.status).json({ error: error.message });
  if ((error as any)?.code === 'P0403' || (error as any)?.code === '42501') return res.status(403).json({ error: 'That belongs to another farm' });
  console.error(`${message}:`, error);
  res.status(500).json({ error: message });
}

async function allow(req: Request, res: Response, roles: string[], message: string): Promise<boolean> {
  const role = await getFarmRole(getUserId(req)!, getFarmId(req)!).catch(() => undefined);
  if (role && roles.includes(role)) return true;
  res.status(403).json({ error: message });
  return false;
}

router.get('/', async (req, res) => {
  try {
    if (!(await allow(req, res, STAFF, 'Only farm staff can use the assistant'))) return;
    res.json(await assistantStatus(getFarmId(req)!));
  } catch (error) { fail(res, error, 'Could not load the assistant'); }
});

// PUT /api/assistant/settings - { enabled, noticeVersion } (owner, after reading the wording)
router.put('/settings', async (req, res) => {
  try {
    if (!(await allow(req, res, ['owner'], "Only the farm's owner can turn the assistant on or off"))) return;
    res.json(await setAssistantEnabled(getFarmId(req)!, getUserId(req)!, req.body ?? {}));
  } catch (error) { fail(res, error, 'Could not save the setting'); }
});

// POST /api/assistant/draft - { text } -> draft records; nothing is saved
router.post('/draft', async (req, res) => {
  try {
    if (!(await allow(req, res, STAFF, 'Only farm staff can use the assistant'))) return;
    res.json(await draftRecords(getFarmId(req)!, req.body?.text));
  } catch (error) { fail(res, error, 'Could not draft records from the note'); }
});

// POST /api/assistant/save - { confirmed: true, text, drafts } saves drafts a person has checked
router.post('/save', async (req, res) => {
  try {
    if (!(await allow(req, res, STAFF, 'Only farm staff can use the assistant'))) return;
    const userId = getUserId(req)!;
    const [me] = rowsOf(await db.execute(sql`SELECT name, email FROM users WHERE id = ${userId}`)) as any[];
    res.status(201).json(await saveDrafts(getFarmId(req)!, { id: userId, name: me?.name || me?.email || 'Staff' }, req.body ?? {}));
  } catch (error) { fail(res, error, 'Could not save the records'); }
});

// POST /api/assistant/ask - { question } -> an answer from the farm's records, with links
router.post('/ask', async (req, res) => {
  try {
    if (!(await allow(req, res, STAFF, 'Only farm staff can use the assistant'))) return;
    res.json(await ask(getFarmId(req)!, req.body?.question));
  } catch (error) { fail(res, error, 'Could not answer the question'); }
});

export default router;
