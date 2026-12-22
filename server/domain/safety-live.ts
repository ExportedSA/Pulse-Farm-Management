import { sql } from 'drizzle-orm';
import { db, systemDb, withFarmDb } from '../db';
import { LOCATION_NOTICE } from '@shared/location-notice';
import { MapError, isoUtc, rowsOf } from './farm-map';
import { listFarmUserIds } from './farms';
import { notifyUsers } from './notifications';
import { sendSmsNotification } from '../services/notifications';
import { visitorsOnSite } from './check-in';
import logger from '../config/logger';

// Live safety (build guide S3): location sharing while clocked in, lone-worker timers, SOS and
// emergency broadcasts.
//
// Location sharing (Privacy Act 2020): off until the farm owner sets how long locations are kept
// and Pulse has the notice staff are shown (shared/location-notice.ts). Each person then opts in
// after reading the notice, and their location is only taken while they're clocked in. Owners and
// managers see it. Points older than the owner's retention period are deleted. A location sent
// with an SOS or an overdue alert stays with that alert.

const UTC_NOW = sql`(now() AT TIME ZONE 'UTC')`;

export interface LocationSettings { enabled: boolean; retentionDays: number | null }

export async function locationSettings(farmId: string): Promise<LocationSettings> {
  const [row] = rowsOf(await db.execute(sql`SELECT settings->'locationSharing' AS s FROM farms WHERE id = ${farmId}`));
  const s = row?.s ?? {};
  const retentionDays = Number.isInteger(s.retentionDays) && s.retentionDays > 0 ? s.retentionDays : null;
  // Never on without a notice and a retention period, whatever was saved
  return { enabled: !!s.enabled && retentionDays != null && LOCATION_NOTICE != null, retentionDays };
}

/** Owners only. Turning it on needs the staff notice and a retention period. */
export async function setLocationSettings(farmId: string, userId: string, input: { enabled: boolean; retentionDays: number | null }) {
  if (input.enabled && !LOCATION_NOTICE) throw new MapError('Location sharing can\'t be turned on until the notice for staff has been added to Pulse', 409);
  if (input.enabled && !input.retentionDays) throw new MapError('Set how many days locations are kept first');
  const value = { enabled: input.enabled, retentionDays: input.retentionDays, changedBy: userId, changedAt: new Date().toISOString() };
  await db.execute(sql`
    UPDATE farms SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{locationSharing}', ${JSON.stringify(value)}::jsonb), updated_at = now()
    WHERE id = ${farmId}`);
  if (!input.enabled) {
    // Off: stop everyone's sharing; what's kept goes at the end of the retention period
    await db.execute(sql`UPDATE staff_location_consents SET withdrawn_at = ${UTC_NOW} WHERE farm_id = ${farmId} AND withdrawn_at IS NULL`);
  }
  if (input.retentionDays) await purgeLocations(farmId, input.retentionDays);
  return locationSettings(farmId);
}

async function openConsent(farmId: string, userId: string) {
  const [row] = rowsOf(await db.execute(sql`
    SELECT id, notice_version AS "noticeVersion", opted_in_at AS "optedInAt" FROM staff_location_consents
    WHERE farm_id = ${farmId} AND user_id = ${userId} AND withdrawn_at IS NULL`));
  return row as { id: string; noticeVersion: string; optedInAt: string } | undefined;
}

/** The open shift of someone on this farm (an open timesheet from the last day) */
export async function onShift(farmId: string, userId: string) {
  const [row] = rowsOf(await db.execute(sql`
    SELECT t.id, t.date, t.start_time AS "startTime" FROM timesheets t JOIN staff_profiles sp ON sp.id = t.staff_profile_id
    WHERE t.farm_id = ${farmId} AND sp.user_id = ${userId} AND t.end_time IS NULL AND t.created_at > ${UTC_NOW} - interval '24 hours'
    ORDER BY t.created_at DESC LIMIT 1`));
  return row as { id: string; date: string; startTime: string } | undefined;
}

async function clockedInUserIds(farmId: string) {
  return rowsOf(await db.execute(sql`
    SELECT sp.user_id AS "userId", u.name, min(t.start_time) AS since
    FROM timesheets t JOIN staff_profiles sp ON sp.id = t.staff_profile_id JOIN users u ON u.id = sp.user_id
    WHERE t.farm_id = ${farmId} AND t.end_time IS NULL AND t.created_at > ${UTC_NOW} - interval '24 hours'
    GROUP BY sp.user_id, u.name ORDER BY u.name`)) as
    { userId: string; name: string; since: string }[];
}

/** What the person's own sharing screen shows */
export async function myLocationStatus(farmId: string, userId: string, role: string | undefined) {
  const settings = await locationSettings(farmId);
  const consent = await openConsent(farmId, userId);
  const current = !!consent && !!LOCATION_NOTICE && consent.noticeVersion === LOCATION_NOTICE.version;
  return {
    notice: LOCATION_NOTICE,
    noticeReady: LOCATION_NOTICE != null,
    farmEnabled: settings.enabled,
    retentionDays: settings.retentionDays,
    sharing: settings.enabled && current,
    // Shared under an older notice: asked to read the new one
    needsNewNotice: !!consent && !current,
    optedInAt: consent ? isoUtc(consent.optedInAt) : null,
    clockedIn: !!(await onShift(farmId, userId)),
    isOwner: role === 'owner',
    canSee: role === 'owner' || role === 'manager',
  };
}

export async function optIn(farmId: string, userId: string, noticeVersion: string) {
  const settings = await locationSettings(farmId);
  if (!settings.enabled) throw new MapError('Location sharing is not turned on for this farm', 409);
  if (!LOCATION_NOTICE || noticeVersion !== LOCATION_NOTICE.version) throw new MapError('Read the current notice first', 409);
  await db.execute(sql`UPDATE staff_location_consents SET withdrawn_at = ${UTC_NOW} WHERE farm_id = ${farmId} AND user_id = ${userId} AND withdrawn_at IS NULL`);
  await db.execute(sql`INSERT INTO staff_location_consents (farm_id, user_id, notice_version, opted_in_at) VALUES (${farmId}, ${userId}, ${noticeVersion}, ${UTC_NOW})`);
}

export async function optOut(farmId: string, userId: string) {
  await db.execute(sql`UPDATE staff_location_consents SET withdrawn_at = ${UTC_NOW} WHERE farm_id = ${farmId} AND user_id = ${userId} AND withdrawn_at IS NULL`);
}

export interface Fix { lat: number; lng: number; accuracyM?: number | null }

/** Keeps a location, only when the farm has sharing on, the person opted in and they're clocked in */
export async function recordLocation(farmId: string, userId: string, fix: Fix) {
  const status = await myLocationStatus(farmId, userId, undefined);
  if (!status.sharing) return { stored: false, reason: status.needsNewNotice ? 'Read the new notice to keep sharing' : 'Location sharing is off' };
  if (!status.clockedIn) return { stored: false, reason: 'Only kept while you are clocked in' };
  await db.execute(sql`
    INSERT INTO staff_locations (farm_id, user_id, recorded_at, lat, lng, accuracy_m)
    VALUES (${farmId}, ${userId}, ${UTC_NOW}, ${fix.lat}, ${fix.lng}, ${fix.accuracyM ?? null})`);
  return { stored: true };
}

/** The last location kept for someone, from their current shift's sharing */
async function lastLocation(farmId: string, userId: string) {
  const [row] = rowsOf(await db.execute(sql`
    SELECT lat, lng, accuracy_m AS "accuracyM", recorded_at AS "recordedAt" FROM staff_locations
    WHERE farm_id = ${farmId} AND user_id = ${userId} ORDER BY recorded_at DESC LIMIT 1`));
  return row ? { lat: Number(row.lat), lng: Number(row.lng), accuracyM: row.accuracyM == null ? null : Number(row.accuracyM), recordedAt: isoUtc(row.recordedAt) } : null;
}

export async function purgeLocations(farmId: string, retentionDays: number) {
  await db.execute(sql`DELETE FROM staff_locations WHERE farm_id = ${farmId} AND recorded_at < ${UTC_NOW} - make_interval(days => ${retentionDays})`);
}

// ===== Alerts: overdue lone workers and SOS =====

const mapLink = (lat: number, lng: number) => `https://www.google.com/maps/search/?api=1&query=${lat.toFixed(6)},${lng.toFixed(6)}`;

async function phonesOf(farmId: string, userIds: string[]) {
  if (userIds.length === 0) return [];
  return rowsOf(await db.execute(sql`
    SELECT DISTINCT ON (user_id) user_id AS "userId", phone FROM staff_profiles
    WHERE farm_id = ${farmId} AND user_id IN (${sql.join(userIds.map(id => sql`${id}`), sql`, `)}) AND COALESCE(phone, '') <> ''
    ORDER BY user_id, is_active DESC`)) as { userId: string; phone: string }[];
}

/** Raises an alert to the farm's owners and managers: in Pulse, by push and by text */
async function raiseAlert(farmId: string, userId: string, kind: 'overdue' | 'sos', fix: (Fix & { at?: string | null }) | null, message: string | null) {
  const [person] = rowsOf(await db.execute(sql`SELECT name FROM users WHERE id = ${userId}`));
  const [alert] = rowsOf(await db.execute(sql`
    INSERT INTO safety_alerts (farm_id, user_id, kind, raised_at, lat, lng, accuracy_m, location_at, message)
    VALUES (${farmId}, ${userId}, ${kind}, ${UTC_NOW}, ${fix?.lat ?? null}, ${fix?.lng ?? null}, ${fix?.accuracyM ?? null},
      ${fix ? (fix.at ? sql`${fix.at}::timestamptz AT TIME ZONE 'UTC'` : UTC_NOW) : null}, ${message})
    RETURNING id`));
  const name = person?.name ?? 'Someone';
  const where = fix ? `Last location: ${mapLink(fix.lat, fix.lng)}${fix.at ? ` (${new Date(fix.at).toLocaleTimeString('en-NZ', { timeZone: 'Pacific/Auckland', hour: 'numeric', minute: '2-digit' })})` : ''}` : 'No location shared.';
  const title = kind === 'sos' ? `SOS from ${name}` : `${name} missed a check-in`;
  const text = kind === 'sos'
    ? `${name} pressed SOS${message ? `: ${message}` : ''}. ${where}`
    : `${name} is working alone and missed their check-in. ${where}`;
  const managers = (await listFarmUserIds(farmId, ['owner', 'manager'])).filter(id => id !== userId);
  await notifyUsers(managers, {
    farmId, type: kind === 'sos' ? 'safety_sos' : 'lone_worker_overdue', title, message: text,
    link: '/app/on-site', priority: 'urgent', metadata: { alertId: alert.id, userId, lat: fix?.lat, lng: fix?.lng },
  }).catch(error => logger.error({ err: error }, 'Failed to send safety alert'));
  for (const p of await phonesOf(farmId, managers)) {
    await sendSmsNotification(p.phone, `Pulse ${title}. ${text}`, 'urgent').catch(error => logger.error({ err: error }, 'Safety alert text failed'));
  }
  return { id: alert.id as string, notified: managers.length };
}

export async function sos(farmId: string, userId: string, fix: Fix | null, message: string | null) {
  // The location sent with an SOS is sent because the person chose to; it's kept with the alert
  return raiseAlert(farmId, userId, 'sos', fix, message);
}

export async function listAlerts(farmId: string) {
  const rows = rowsOf(await db.execute(sql`
    SELECT a.id, a.kind, a.user_id AS "userId", u.name, a.raised_at AS "raisedAt", a.lat, a.lng, a.accuracy_m AS "accuracyM",
      a.location_at AS "locationAt", a.message, a.resolved_at AS "resolvedAt", r.name AS "resolvedByName"
    FROM safety_alerts a JOIN users u ON u.id = a.user_id LEFT JOIN users r ON r.id = a.resolved_by
    WHERE a.farm_id = ${farmId} AND (a.resolved_at IS NULL OR a.raised_at > ${UTC_NOW} - interval '7 days')
    ORDER BY a.resolved_at NULLS FIRST, a.raised_at DESC LIMIT 100`));
  return rows.map(r => ({
    ...r, lat: r.lat == null ? null : Number(r.lat), lng: r.lng == null ? null : Number(r.lng),
    raisedAt: isoUtc(r.raisedAt), locationAt: isoUtc(r.locationAt), resolvedAt: isoUtc(r.resolvedAt),
  }));
}

export async function resolveAlert(farmId: string, userId: string, id: string) {
  const [row] = rowsOf(await db.execute(sql`
    UPDATE safety_alerts SET resolved_at = ${UTC_NOW}, resolved_by = ${userId} WHERE id = ${id} AND farm_id = ${farmId} AND resolved_at IS NULL RETURNING id`));
  if (!row) throw new MapError('Alert not found or already dealt with', 404);
}

// ===== Lone-worker timer =====

async function openTimer(farmId: string, userId: string) {
  const [row] = rowsOf(await db.execute(sql`
    SELECT id, interval_minutes AS "intervalMinutes", started_at AS "startedAt", next_due_at AS "nextDueAt", last_ok_at AS "lastOkAt", alert_id AS "alertId"
    FROM lone_worker_sessions WHERE farm_id = ${farmId} AND user_id = ${userId} AND ended_at IS NULL`));
  return row ? { ...row, startedAt: isoUtc(row.startedAt), nextDueAt: isoUtc(row.nextDueAt), lastOkAt: isoUtc(row.lastOkAt) } : null;
}

export async function myTimer(farmId: string, userId: string) {
  const timer = await openTimer(farmId, userId);
  return { timer, overdue: !!timer && new Date(timer.nextDueAt!) <= new Date(), clockedIn: !!(await onShift(farmId, userId)) };
}

export async function startTimer(farmId: string, userId: string, intervalMinutes: number) {
  if (!(await onShift(farmId, userId))) throw new MapError('Clock in first: the timer runs while you are clocked in', 409);
  await db.execute(sql`UPDATE lone_worker_sessions SET ended_at = ${UTC_NOW} WHERE farm_id = ${farmId} AND user_id = ${userId} AND ended_at IS NULL`);
  await db.execute(sql`
    INSERT INTO lone_worker_sessions (farm_id, user_id, interval_minutes, started_at, next_due_at)
    VALUES (${farmId}, ${userId}, ${intervalMinutes}, ${UTC_NOW}, ${UTC_NOW} + make_interval(mins => ${intervalMinutes}))`);
  return myTimer(farmId, userId);
}

/** "I'm OK": the next check-in is due one interval from now. An overdue alert is marked dealt with. */
export async function checkInOk(farmId: string, userId: string) {
  const timer = await openTimer(farmId, userId);
  if (!timer) throw new MapError('No lone-worker timer is running', 404);
  await db.execute(sql`
    UPDATE lone_worker_sessions SET last_ok_at = ${UTC_NOW}, next_due_at = ${UTC_NOW} + make_interval(mins => interval_minutes), alert_id = NULL
    WHERE id = ${timer.id}`);
  if (timer.alertId) {
    await db.execute(sql`UPDATE safety_alerts SET resolved_at = ${UTC_NOW}, resolved_by = ${userId} WHERE id = ${timer.alertId} AND resolved_at IS NULL`);
    const managers = (await listFarmUserIds(farmId, ['owner', 'manager'])).filter(id => id !== userId);
    const [person] = rowsOf(await db.execute(sql`SELECT name FROM users WHERE id = ${userId}`));
    await notifyUsers(managers, {
      farmId, type: 'lone_worker_ok', title: `${person?.name ?? 'Someone'} checked in`,
      message: `${person?.name ?? 'They'} checked in after the missed check-in.`, link: '/app/on-site', priority: 'high',
    }).catch(() => {});
  }
  return myTimer(farmId, userId);
}

export async function stopTimer(farmId: string, userId: string) {
  await db.execute(sql`UPDATE lone_worker_sessions SET ended_at = ${UTC_NOW} WHERE farm_id = ${farmId} AND user_id = ${userId} AND ended_at IS NULL`);
}

/** Overdue lone workers raise one alert each (with their last known location); timers end at clock-out */
export async function runLoneWorkerChecks(farmId: string) {
  const open = rowsOf(await db.execute(sql`
    SELECT id, user_id AS "userId", next_due_at <= ${UTC_NOW} AS due, alert_id AS "alertId"
    FROM lone_worker_sessions WHERE farm_id = ${farmId} AND ended_at IS NULL`));
  let raised = 0;
  for (const s of open) {
    if (!(await onShift(farmId, s.userId))) {
      await db.execute(sql`UPDATE lone_worker_sessions SET ended_at = ${UTC_NOW} WHERE id = ${s.id}`);
      continue;
    }
    // One alert per missed check-in (runs never overlap: see runSafetyChecks)
    if (!s.due || s.alertId) continue;
    const last = await lastLocation(farmId, s.userId);
    const alert = await raiseAlert(farmId, s.userId, 'overdue', last ? { lat: last.lat, lng: last.lng, accuracyM: last.accuracyM, at: last.recordedAt } : null, null);
    await db.execute(sql`UPDATE lone_worker_sessions SET alert_id = ${alert.id} WHERE id = ${s.id}`);
    raised++;
  }
  return raised;
}

// ===== Who's on site, and emergency broadcasts =====

export async function onSite(farmId: string) {
  const staff = await clockedInUserIds(farmId);
  const settings = await locationSettings(farmId);
  const timers = rowsOf(await db.execute(sql`
    SELECT user_id AS "userId", next_due_at AS "nextDueAt", alert_id AS "alertId" FROM lone_worker_sessions WHERE farm_id = ${farmId} AND ended_at IS NULL`));
  const sharing = new Set(rowsOf(await db.execute(sql`
    SELECT user_id AS "userId" FROM staff_location_consents WHERE farm_id = ${farmId} AND withdrawn_at IS NULL`)).map(r => r.userId));
  return {
    locationSharing: settings,
    staff: await Promise.all(staff.map(async p => {
      const t = timers.find(x => x.userId === p.userId);
      return {
        userId: p.userId, name: p.name, since: p.since,
        sharing: settings.enabled && sharing.has(p.userId),
        location: settings.enabled && sharing.has(p.userId) ? await lastLocation(farmId, p.userId) : null,
        loneWorker: t ? { nextDueAt: isoUtc(t.nextDueAt), overdue: !!t.alertId || new Date(isoUtc(t.nextDueAt)!) <= new Date() } : null,
      };
    })),
    visitors: (await visitorsOnSite(farmId)).map(({ phone: _phone, ...v }) => v),
    alerts: (await listAlerts(farmId)).filter(a => !a.resolvedAt),
  };
}

/** Sends a message to everyone on site: staff clocked in (Pulse, push, text) and checked-in visitors (their check-in page, text) */
export async function broadcast(farmId: string, userId: string, message: string) {
  const text = message.trim();
  if (!text) throw new MapError('Write the message');
  const [farm] = rowsOf(await db.execute(sql`SELECT name FROM farms WHERE id = ${farmId}`));
  const [b] = rowsOf(await db.execute(sql`
    INSERT INTO safety_broadcasts (farm_id, sent_by, message, sent_at) VALUES (${farmId}, ${userId}, ${text}, ${UTC_NOW}) RETURNING id`));
  const staff = (await clockedInUserIds(farmId)).filter(p => p.userId !== userId);
  const phones = new Map((await phonesOf(farmId, staff.map(p => p.userId))).map(p => [p.userId, p.phone]));
  await notifyUsers(staff.map(p => p.userId), {
    farmId, type: 'safety_broadcast', title: `Emergency message from ${farm?.name ?? 'the farm'}`, message: text,
    link: '/app/emergency', priority: 'urgent', metadata: { broadcastId: b.id },
  }).catch(error => logger.error({ err: error }, 'Broadcast notification failed'));
  for (const p of staff) {
    const channels = ['app', 'push'];
    const phone = phones.get(p.userId);
    if (phone) {
      await sendSmsNotification(phone, `${farm?.name ?? 'Farm'} emergency: ${text}`, 'urgent').catch(error => logger.error({ err: error }, 'Broadcast text failed'));
      channels.push('text');
    }
    await db.execute(sql`
      INSERT INTO safety_broadcast_recipients (farm_id, broadcast_id, user_id, name, channels) VALUES (${farmId}, ${b.id}, ${p.userId}, ${p.name}, ${JSON.stringify(channels)}::jsonb)`);
  }
  const visitors = await visitorsOnSite(farmId);
  for (const v of visitors) {
    const channels = ['check-in page'];
    if (v.phone) {
      await sendSmsNotification(v.phone, `${farm?.name ?? 'Farm'} emergency: ${text}`, 'urgent').catch(error => logger.error({ err: error }, 'Broadcast text failed'));
      channels.push('text');
    }
    await db.execute(sql`
      INSERT INTO safety_broadcast_recipients (farm_id, broadcast_id, sign_in_id, name, channels) VALUES (${farmId}, ${b.id}, ${v.id}, ${v.name}, ${JSON.stringify(channels)}::jsonb)`);
  }
  return { id: b.id as string, staff: staff.length, visitors: visitors.length };
}

export async function listBroadcasts(farmId: string) {
  const rows = rowsOf(await db.execute(sql`
    SELECT b.id, b.message, b.sent_at AS "sentAt", u.name AS "sentByName",
      COALESCE((SELECT json_agg(json_build_object('name', r.name, 'kind', CASE WHEN r.user_id IS NULL THEN 'visitor' ELSE 'staff' END,
        'channels', r.channels, 'seenAt', r.seen_at) ORDER BY r.name) FROM safety_broadcast_recipients r WHERE r.broadcast_id = b.id), '[]') AS recipients
    FROM safety_broadcasts b JOIN users u ON u.id = b.sent_by
    WHERE b.farm_id = ${farmId} ORDER BY b.sent_at DESC LIMIT 50`));
  return rows.map(r => ({ ...r, sentAt: isoUtc(r.sentAt) }));
}

// ===== Scheduled: every minute =====

/** Lone-worker alerts, then location points past each farm's retention period */
let checking = false;
export async function runSafetyChecks() {
  if (checking) return { alerts: 0 };
  checking = true;
  try {
    return await safetyChecks();
  } finally {
    checking = false;
  }
}

async function safetyChecks() {
  const farms = rowsOf(await systemDb.execute(sql`
    SELECT DISTINCT farm_id AS "farmId" FROM lone_worker_sessions WHERE ended_at IS NULL
    UNION SELECT DISTINCT farm_id FROM staff_locations`));
  let alerts = 0;
  for (const { farmId } of farms) {
    await withFarmDb(farmId, async () => {
      alerts += await runLoneWorkerChecks(farmId);
      const { retentionDays } = await locationSettings(farmId);
      // No retention period saved (sharing was never set up properly): nothing is kept
      if (retentionDays) await purgeLocations(farmId, retentionDays);
      else await db.execute(sql`DELETE FROM staff_locations WHERE farm_id = ${farmId}`);
    }).catch(error => logger.error({ err: error, farmId }, 'Safety checks failed for a farm'));
  }
  return { alerts };
}
