// 12-month audit pack and auditor links (build guide C5).
//   /api/audit-packs     owners and managers: build a pack, download it, share it, turn links off, see who opened them
//   /api/audit-share     an auditor's link: no sign-in, read-only (GET only), every open and download logged
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireFarm, getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import { guestOf } from '../domain/guest-access';
import { withFarmDb } from '../db';
import logger from '../config/logger';
import { toCsv, type TwelveMonthPack } from '../domain/compliance-pack';
import { packFileName, packPdf, packZip } from '../domain/audit-files';
import {
  AuditError, MAX_LINK_DAYS, MAX_PACK_DAYS, buildAndSavePack, createLink, findLink, getPack, linkViews, listPacks, logView, revokeLink,
} from '../domain/audit-share';

const uuid = z.string().uuid();

const route = (fn: (req: Request, res: Response) => Promise<unknown>, message: string) =>
  async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof AuditError) return res.status(error.status).json({ error: error.message });
      if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors[0]?.message ?? 'Invalid request' });
      if ((error as any)?.code === 'P0403') return res.status(404).json({ error: 'Not found' });
      logger.error({ err: error }, message);
      res.status(500).json({ error: message });
    }
  };

/** Sends one of the pack's files: pdf, zip (every CSV), or one section's CSV */
async function sendFile(res: Response, pack: TwelveMonthPack, kind: string, section?: string, sharedWith?: string) {
  if (kind === 'pdf') {
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${packFileName(pack, 'pdf')}"`);
    return res.send(packPdf(pack, sharedWith));
  }
  if (kind === 'zip') {
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${packFileName(pack, 'zip')}"`);
    return res.send(await packZip(pack, sharedWith));
  }
  const s = pack.sections.find(x => x.key === section);
  if (!s) throw new AuditError('No such section', 404);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${packFileName(pack, 'csv').replace(/\.csv$/, `-${s.key.replace(/_/g, '-')}.csv`)}"`);
  return res.send(toCsv(s));
}

// ===== The farm's own packs =====

export const auditPacksRouter = Router();
auditPacksRouter.use(requireFarm);
// Owners and managers only: a pack holds the whole farm's records. An auditor (or family member)
// the owner has given access to (P2) can open and download the packs, nothing more.
auditPacksRouter.use(async (req, res, next) => {
  try {
    const role = await getFarmRole(getUserId(req)!, getFarmId(req)!);
    if (role === 'owner' || role === 'manager') return next();
    const guest = req.method === 'GET' && !req.path.startsWith('/links/') ? await guestOf(getFarmId(req)!, getUserId(req)!) : undefined;
    if (guest?.active && (guest.kind === 'auditor' || guest.kind === 'family')) {
      res.locals.guestReader = true;
      return next();
    }
    return res.status(403).json({ error: 'Only owners and managers can see audit packs' });
  } catch (error) {
    next(error);
  }
});

auditPacksRouter.get('/', route(async (req, res) => {
  const packs = await listPacks(getFarmId(req)!);
  // The owner's shared links are not a guest's business
  res.json({ packs: res.locals.guestReader ? packs.map((p: any) => ({ ...p, links: [] })) : packs, maxLinkDays: MAX_LINK_DAYS, maxPackDays: MAX_PACK_DAYS });
}, 'Failed to load audit packs'));

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Give dates as YYYY-MM-DD')
  .refine(d => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), 'That date doesn’t exist');

auditPacksRouter.post('/', route(async (req, res) => {
  const body = z.object({
    from: day.optional(),
    to: day.optional(),
    preparedFor: z.string().trim().max(200, 'Keep who it’s for under 200 characters').optional()
      .transform(v => (v ? v : undefined)),
  }).parse(req.body ?? {});
  res.status(201).json(await buildAndSavePack(getFarmId(req)!, getUserId(req)!, body));
}, 'Failed to build the audit pack'));

auditPacksRouter.get('/:id', route(async (req, res) => {
  res.json(await getPack(getFarmId(req)!, uuid.parse(req.params.id)));
}, 'Failed to load the audit pack'));

auditPacksRouter.get('/:id/:kind', route(async (req, res) => {
  const kind = z.enum(['pdf', 'zip']).parse(req.params.kind);
  await sendFile(res, await getPack(getFarmId(req)!, uuid.parse(req.params.id)), kind);
}, 'Failed to make the audit pack file'));

auditPacksRouter.get('/:id/csv/:section', route(async (req, res) => {
  await sendFile(res, await getPack(getFarmId(req)!, uuid.parse(req.params.id)), 'csv', req.params.section);
}, 'Failed to make the CSV'));

auditPacksRouter.post('/:id/links', route(async (req, res) => {
  const body = z.object({
    label: z.string().trim().min(1, 'Say who the link is for').max(200),
    days: z.number().int().min(1, 'A link lasts at least 1 day').max(MAX_LINK_DAYS, `A link can last up to ${MAX_LINK_DAYS} days`),
  }).parse(req.body ?? {});
  res.status(201).json(await createLink(getFarmId(req)!, getUserId(req)!, uuid.parse(req.params.id), body.label, body.days));
}, 'Failed to make the link'));

auditPacksRouter.post('/links/:linkId/revoke', route(async (req, res) => {
  await revokeLink(getFarmId(req)!, getUserId(req)!, uuid.parse(req.params.linkId));
  res.json({ ok: true });
}, 'Failed to turn the link off'));

auditPacksRouter.get('/links/:linkId/views', route(async (req, res) => {
  res.json(await linkViews(getFarmId(req)!, uuid.parse(req.params.linkId)));
}, 'Failed to load the link’s views'));

// ===== An auditor's link (public, read-only) =====

export const auditShareRouter = Router();

const shared = (what: (req: Request) => string, send: (req: Request, res: Response, pack: TwelveMonthPack, label: string) => Promise<unknown>) =>
  route(async (req, res) => {
    const link = await findLink(req.params.token);
    await withFarmDb(link.farmId, async () => {
      const pack = await getPack(link.farmId, link.packId);
      if (req.params.section && !pack.sections.some(x => x.key === req.params.section)) throw new AuditError('No such section', 404);
      await logView(link, what(req), req.ip, req.get('user-agent'));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Robots-Tag', 'noindex');
      await send(req, res, pack, link.label);
    });
  }, 'Failed to open the audit pack');

auditShareRouter.get('/:token', shared(() => 'page', async (_req, res, pack, label) => {
  res.json({ ...pack, sharedWith: label, readOnly: true });
}));
auditShareRouter.get('/:token/:kind', (req, res, next) => (['pdf', 'zip'].includes(req.params.kind) ? next() : res.status(404).json({ error: 'Not found' })),
  shared(req => req.params.kind, (req, res, pack, label) => sendFile(res, pack, req.params.kind, undefined, label)));
auditShareRouter.get('/:token/csv/:section', shared(req => `csv ${req.params.section}`, (req, res, pack, label) => sendFile(res, pack, 'csv', req.params.section, label)));
// Nothing can be changed through a link
auditShareRouter.use((req, res) => res.status(req.method === 'GET' ? 404 : 405).json({ error: req.method === 'GET' ? 'Not found' : 'This link is read-only' }));
