// Outside people's access (build guide P2): a guest reaches only their kind's area of the farm's
// records, only until their end date, and every record they open is written to the farm's
// activity log (action "view", with the guest's kind). Checked on every request, so ending or
// revoking access works at once.
import type { NextFunction, Request, Response } from 'express';
import { systemDb } from '../db';
import { auditEvents } from '@shared/platform-schema';
import { GUEST_KIND_INFO, type GuestKind } from '@shared/guest-access';
import { getFarmId, getUserId } from './auth';
import { recordOf } from './audit';
import { guestOf } from '../domain/guest-access';
import logger from '../config/logger';

const p = (prefix: string) => new RegExp(`^/${prefix}(/|$)`);

// What every guest needs for the app to run, even after their access has ended (no farm records)
const ALWAYS = [p('auth'), /^\/farms\/?$/, /^\/farms\/[^/]+\/switch$/, /^\/users?\/me$/, p('notifications'),
  /^\/guest-access\/me$/, p('user-preferences')];

// The farm's records each kind can read; null: all of them
export const GUEST_READ: Record<GuestKind, RegExp[] | null> = {
  vet: ['animals', 'animal-events', 'treatments', 'treatment-withholdings', 'products', 'product-batches', 'batch-lifecycle-events',
    'conditions', 'veterinary', 'vaccination', 'health', 'health-reports', 'analytics/health', 'milk-withholdings',
    'medicine-compliance', 'lineage', 'weight', 'reproduction', 'reproduction-events', 'alerts', 'vet-authorisations', 'groups'].map(p),
  accountant: ['stock-recon', 'financial', 'budgeting'].map(p),
  auditor: ['audit-packs'].map(p),
  consultant: ['land', 'pastures', 'pasture-walks', 'pasture-movements', 'farm-map', 'paddock-map', 'mob-moves', 'weather'].map(p),
  family: null,
};

// What each kind can change: only a vet, authorising treatment plans
const GUEST_WRITE: Partial<Record<GuestKind, RegExp[]>> = {
  vet: [/^\/vet-authorisations\/?$/, /^\/vet-authorisations\/[^/]+\/revoke$/],
};

export async function guestGuard(req: Request, res: Response, next: NextFunction) {
  const userId = getUserId(req);
  const farmId = getFarmId(req);
  if (!userId || !farmId) return next();
  let guest;
  try {
    guest = await guestOf(farmId, userId);
  } catch (err: any) {
    // A database without migration 0053 has no guests
    if (err?.code === '42P01') return next();
    logger.error({ err }, 'Could not check guest access');
    return res.status(503).json({ error: 'Could not check your access. Try again.' });
  }
  if (!guest || ALWAYS.some(r => r.test(req.path))) return next();
  const info = GUEST_KIND_INFO[guest.kind];
  if (!guest.active) {
    return res.status(403).json({
      code: 'guest_access_ended',
      error: guest.revoked ? 'The farm has ended your access' : `Your access to this farm ended on ${guest.endsOn}`,
    });
  }
  const reading = req.method === 'GET' || req.method === 'HEAD';
  const areas = reading ? GUEST_READ[guest.kind] : GUEST_WRITE[guest.kind] ?? [];
  if (areas !== null && !areas.some(r => r.test(req.path))) {
    return res.status(403).json({
      code: 'guest_area',
      error: reading ? `As the farm's ${info.label.toLowerCase()} you see only: ${info.area}` : 'Your access is read-only',
    });
  }
  if (reading) {
    // Noted now: routers change req.path as the request passes through them
    const path = (req.baseUrl + req.path).slice(0, 300);
    const { type, id } = recordOf(req.path);
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      systemDb.insert(auditEvents).values({
        farmId, userId, action: 'view', recordType: type, recordId: id, method: req.method, path, status: res.statusCode,
        details: { guest: guest!.kind },
      }).catch(err => logger.error({ err, path }, 'Could not record a guest view'));
    });
  }
  next();
}
