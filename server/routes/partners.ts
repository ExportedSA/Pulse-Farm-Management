// Phones and partners (build guide R3–R6): partner export files, spreading proof and Xero
import { Router, type Request, type Response } from 'express';
import { getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import { MapError } from '../domain/farm-map';
import { runImport } from '../domain/partner-imports';
import { checkSpreading, proofRecords, recordProofs } from '../domain/spreading-proof';
import * as xero from '../domain/xero';
import { importKind, type ImportKind } from '@shared/partner-imports';

function fail(res: Response, error: unknown, message: string) {
  if (error instanceof MapError) return res.status(error.status).json({ error: error.message });
  console.error(`${message}:`, error);
  res.status(500).json({ error: message });
}

async function allow(req: Request, res: Response, roles: string[], what: string): Promise<boolean> {
  const role = await getFarmRole(getUserId(req)!, getFarmId(req)!).catch(() => undefined);
  if (role && roles.includes(role)) return true;
  res.status(403).json({ error: `Only ${what}` });
  return false;
}
const MANAGERS = ['owner', 'manager'];
const day = (v: unknown, fallback: string) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : fallback);

// ===== /api/partner-imports =====
export const importsRouter = Router();

// POST /api/partner-imports/:kind/check - { rows } -> what would be brought in, and each row's problems
importsRouter.post('/:kind/check', async (req, res) => {
  try {
    if (!importKind(req.params.kind)) return res.status(404).json({ error: 'Unknown import' });
    if (!(await allow(req, res, MANAGERS, 'owners and managers can bring in records'))) return;
    res.json(await runImport(getFarmId(req)!, getUserId(req)!, req.params.kind as ImportKind, req.body?.rows, true));
  } catch (error) { fail(res, error, 'Could not check the file'); }
});

// POST /api/partner-imports/:kind - { rows } -> saves the rows that pass
importsRouter.post('/:kind', async (req, res) => {
  try {
    if (!importKind(req.params.kind)) return res.status(404).json({ error: 'Unknown import' });
    if (!(await allow(req, res, MANAGERS, 'owners and managers can bring in records'))) return;
    res.status(201).json(await runImport(getFarmId(req)!, getUserId(req)!, req.params.kind as ImportKind, req.body?.rows, false));
  } catch (error) { fail(res, error, 'Could not bring in the file'); }
});

// ===== /api/spreading-proofs =====
export const spreadingRouter = Router();

// GET /api/spreading-proofs/records - fertiliser and effluent records to check
spreadingRouter.get('/records', async (req, res) => {
  try { res.json(await proofRecords(getFarmId(req)!)); } catch (error) { fail(res, error, 'Could not load the records'); }
});

// GET /api/spreading-proofs?recordId= - a record's proofs, with shapes
spreadingRouter.get('/', async (req, res) => {
  try {
    if (typeof req.query.recordId !== 'string') return res.status(400).json({ error: 'recordId is needed' });
    res.json(await recordProofs(getFarmId(req)!, req.query.recordId));
  } catch (error) { fail(res, error, 'Could not load the spreading proof'); }
});

// POST /api/spreading-proofs - { recordId, source, fileName, shapes, swathM? }
spreadingRouter.post('/', async (req, res) => {
  try {
    if (!(await allow(req, res, MANAGERS, 'owners and managers can check spreading'))) return;
    res.status(201).json(await checkSpreading(getFarmId(req)!, getUserId(req)!, req.body ?? {}));
  } catch (error) { fail(res, error, 'Could not check the spreading file'); }
});

// ===== /api/xero =====
export const xeroRouter = Router();

xeroRouter.get('/status', async (req, res) => {
  try { res.json(await xero.status(getFarmId(req)!)); } catch (error) { fail(res, error, 'Could not load the Xero link'); }
});

// GET /api/xero/connect -> { url } to send the owner to Xero's sign-in
xeroRouter.get('/connect', async (req, res) => {
  try {
    if (!(await allow(req, res, ['owner'], 'the farm owner can connect Xero'))) return;
    res.json({ url: xero.connectUrl(getFarmId(req)!, getUserId(req)!) });
  } catch (error) { fail(res, error, 'Could not start the Xero sign-in'); }
});

// GET /api/xero/callback?code&state - Xero sends the owner back here
xeroRouter.get('/callback', async (req, res) => {
  const back = (result: string) => res.redirect(`/app/partners?tab=xero&xero=${encodeURIComponent(result)}`);
  try {
    if (typeof req.query.error === 'string') return back('cancelled');
    const { farmId, userId } = xero.readState(String(req.query.state ?? ''));
    if (userId !== getUserId(req) || farmId !== getFarmId(req)) return back('wrong-farm');
    if (!(await allow(req, res, ['owner'], 'the farm owner can connect Xero'))) return;
    await xero.finishConnect(farmId, userId, String(req.query.code ?? ''));
    back('connected');
  } catch (error) {
    console.error('Xero sign-in:', error);
    back('failed');
  }
});

xeroRouter.delete('/', async (req, res) => {
  try {
    if (!(await allow(req, res, ['owner'], 'the farm owner can disconnect Xero'))) return;
    await xero.disconnect(getFarmId(req)!);
    res.json({ ok: true });
  } catch (error) { fail(res, error, 'Could not disconnect Xero'); }
});

xeroRouter.get('/accounts', async (req, res) => {
  try {
    if (!(await allow(req, res, MANAGERS, 'owners and managers can send expenses to Xero'))) return;
    res.json(await xero.expenseAccounts(getFarmId(req)!));
  } catch (error) { fail(res, error, 'Could not load the Xero accounts'); }
});

// GET /api/xero/expenses?from&to - expenses not yet sent
xeroRouter.get('/expenses', async (req, res) => {
  try {
    if (!(await allow(req, res, MANAGERS, 'owners and managers can send expenses to Xero'))) return;
    const to = day(req.query.to, new Date().toISOString().slice(0, 10));
    res.json(await xero.expenseList(getFarmId(req)!, day(req.query.from, `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`), to));
  } catch (error) { fail(res, error, 'Could not load the expenses'); }
});

// GET /api/xero/expenses.csv?from&to - every expense in the range, for a bookkeeper
xeroRouter.get('/expenses.csv', async (req, res) => {
  try {
    if (!(await allow(req, res, MANAGERS, 'owners and managers can download expenses'))) return;
    const to = day(req.query.to, new Date().toISOString().slice(0, 10));
    const from = day(req.query.from, `${Number(to.slice(0, 4)) - 1}${to.slice(4)}`);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="pulse-expenses-${from}-to-${to}.csv"`);
    res.send(await xero.expensesCsv(getFarmId(req)!, from, to));
  } catch (error) { fail(res, error, 'Could not make the expenses file'); }
});

// POST /api/xero/send - { expenseIds, accountCode, amountType } -> draft bills in Xero
xeroRouter.post('/send', async (req, res) => {
  try {
    if (!(await allow(req, res, MANAGERS, 'owners and managers can send expenses to Xero'))) return;
    res.json(await xero.sendExpenses(getFarmId(req)!, req.body ?? {}));
  } catch (error) { fail(res, error, 'Could not send the expenses'); }
});
