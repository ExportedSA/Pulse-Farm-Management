// Outside people's access (build guide P2): the owner invites, lists, extends and ends it, and sees
// what each person opened; a guest sees their own access; a vet authorises treatment plans.
import { Router, type Request, type Response } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db';
import { getFarmId, getUserId } from '../middleware/auth';
import { getFarmRole } from '../domain/farms';
import { MapError, rowsOf } from '../domain/farm-map';
import {
  authorise, guestOf, guestViews, inviteGuest, listAuthorisations, listGuests, revokeAuthorisation, revokeGuest, setGuestEnd,
} from '../domain/guest-access';
import { GUEST_KINDS, type MyGuestAccess } from '@shared/guest-access';

export const guestAccessRouter = Router();
export const vetAuthorisationsRouter = Router();

function fail(res: Response, error: unknown, message: string) {
  if (error instanceof MapError) return res.status(error.status).json({ error: error.message });
  if (error instanceof z.ZodError) return res.status(400).json({ error: error.errors.map(e => e.message).join('; ') });
  console.error(`${message}:`, error);
  res.status(500).json({ error: message });
}

async function ownerOnly(req: Request, res: Response): Promise<boolean> {
  const role = await getFarmRole(getUserId(req)!, getFarmId(req)!).catch(() => undefined);
  if (role === 'owner') return true;
  res.status(403).json({ error: "Only the farm's owner can manage outside access" });
  return false;
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Give the end date as YYYY-MM-DD');

// GET /api/guest-access/me - am I a guest on my current farm, and until when
guestAccessRouter.get('/me', async (req, res) => {
  try {
    const farmId = getFarmId(req);
    const g = farmId ? await guestOf(farmId, getUserId(req)!) : undefined;
    if (!g) return res.json({ guest: false } satisfies MyGuestAccess);
    const [f] = rowsOf(await db.execute(sql`SELECT name FROM farms WHERE id = ${farmId}`)) as any[];
    res.json({ guest: true, kind: g.kind, endsOn: g.endsOn, active: g.active, farmName: f?.name } satisfies MyGuestAccess);
  } catch (error) { fail(res, error, 'Failed to check your access'); }
});

// GET /api/guest-access - the farm's outside people and open invites (owner)
guestAccessRouter.get('/', async (req, res) => {
  try {
    if (!(await ownerOnly(req, res))) return;
    res.json(await listGuests(getFarmId(req)!));
  } catch (error) { fail(res, error, 'Failed to fetch outside access'); }
});

// POST /api/guest-access - invite someone by email with their area and end date (owner)
guestAccessRouter.post('/', async (req, res) => {
  try {
    if (!(await ownerOnly(req, res))) return;
    const body = z.object({ email: z.string().trim().email('Give a valid email address'), kind: z.enum(GUEST_KINDS), endsOn: day }).parse(req.body);
    const user = (req as any).user;
    res.status(201).json(await inviteGuest(getFarmId(req)!, { userId: user.userId, name: user.name }, body.email, body.kind, body.endsOn));
  } catch (error) { fail(res, error, 'Failed to invite'); }
});

// PUT /api/guest-access/:id - change the end date (owner)
guestAccessRouter.put('/:id', async (req, res) => {
  try {
    if (!(await ownerOnly(req, res))) return;
    await setGuestEnd(getFarmId(req)!, req.params.id, z.object({ endsOn: day }).parse(req.body).endsOn);
    res.json({ ok: true });
  } catch (error) { fail(res, error, 'Failed to change the end date'); }
});

// POST /api/guest-access/:id/revoke - end it now (owner)
guestAccessRouter.post('/:id/revoke', async (req, res) => {
  try {
    if (!(await ownerOnly(req, res))) return;
    await revokeGuest(getFarmId(req)!, req.params.id, getUserId(req)!);
    res.json({ ok: true });
  } catch (error) { fail(res, error, 'Failed to end access'); }
});

// GET /api/guest-access/:id/views - what they opened (owner)
guestAccessRouter.get('/:id/views', async (req, res) => {
  try {
    if (!(await ownerOnly(req, res))) return;
    res.json(await guestViews(getFarmId(req)!, req.params.id));
  } catch (error) { fail(res, error, 'Failed to fetch views'); }
});

// ---- Vet authorisations of treatment plans ----

// GET /api/vet-authorisations[?productId=]
vetAuthorisationsRouter.get('/', async (req, res) => {
  try {
    const productId = typeof req.query.productId === 'string' && /^[0-9a-f-]{36}$/i.test(req.query.productId) ? req.query.productId : undefined;
    res.json(await listAuthorisations(getFarmId(req)!, productId));
  } catch (error) { fail(res, error, 'Failed to fetch authorisations'); }
});

// POST /api/vet-authorisations - the farm's vet authorises a medicine's treatment plan
vetAuthorisationsRouter.post('/', async (req, res) => {
  try {
    const body = z.object({
      productId: z.string().uuid('Choose the medicine'),
      plan: z.string().trim().min(1, 'Write the treatment plan').max(5000),
      conditions: z.string().max(2000).nullish(),
      validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Give the date it is valid until'),
      vetRegistration: z.string().max(40).nullish(),
    }).parse(req.body);
    res.status(201).json(await authorise(getFarmId(req)!, getUserId(req)!, body));
  } catch (error) { fail(res, error, 'Failed to authorise'); }
});

// POST /api/vet-authorisations/:id/revoke - the owner, or the vet who gave it, withdraws it
vetAuthorisationsRouter.post('/:id/revoke', async (req, res) => {
  try {
    const role = await getFarmRole(getUserId(req)!, getFarmId(req)!).catch(() => undefined);
    await revokeAuthorisation(getFarmId(req)!, req.params.id, getUserId(req)!, role === 'owner');
    res.json({ ok: true });
  } catch (error) { fail(res, error, 'Failed to withdraw the authorisation'); }
});
