// NAIT that sends itself (build guide C1), until OSPRI grants API access.
//
// Every NAIT action the farm owes is worked out from its records, the way the stock tally is made
// from the register (syncAnimalMovements): calves born here are registered, animals leaving send a
// movement, animals arriving receive one, and deaths are declared. Each has its due date from the
// farm's NAIT rules (shared/nait-rules.ts, which cites OSPRI for each). The farm downloads NAIT's
// tag files, does the movement or registration in NAIT, and marks the actions sent with NAIT's
// reference. Overdue actions alert the owners and the person responsible.
//
// Pulse doesn't talk to NAIT itself yet: that needs OSPRI's API access. When it comes, sending
// replaces the file step here and the rest stays.
import { randomUUID } from 'crypto';
import { and, eq, inArray, isNull, isNotNull, sql } from 'drizzle-orm';
import { db } from '../db';
import {
  animals, animalTagHistory, calvingRecords, farmMembers, farms, naitQueue, naitRecords, settings, stockTransactions, users,
} from '@shared/schema';
import {
  DEFAULT_NAIT_RULES, NAIT_ACTIONS, NAIT_SOURCES, NAIT_SOURCES_READ_ON, OPEN_NAIT_STATUSES, RULE_SOURCES,
  deathDue, movementDue, registrationDue, rfidNumber,
  type NaitAction, type NaitRules, type NaitStatus, type RegistrationBasis,
} from '@shared/nait-rules';
import { farmToday } from './stock';
import { listFarmUserIds } from './farms';
import { notifyUsers } from './notifications';
import logger from '../config/logger';

export class NaitError extends Error {
  constructor(message: string, public status = 400, public details?: unknown) { super(message); }
}

const label = (a: { visualId: string | null; lifetimeId: string | null; eid: string | null }) => a.visualId || a.lifetimeId || a.eid || 'animal';

// ----- Rules -----

const RULES_KEY = 'nait.rules';

/** The farm's NAIT rules; the first time, Pulse starts tracking from today */
export async function naitRules(farmId: string): Promise<NaitRules> {
  const [row] = await db.select({ value: settings.value }).from(settings)
    .where(and(eq(settings.farmId, farmId), eq(settings.key, RULES_KEY)));
  if (row) return { ...DEFAULT_NAIT_RULES, ...(row.value as Partial<NaitRules>) };
  const rules = { ...DEFAULT_NAIT_RULES, trackFrom: await farmToday(farmId) };
  await db.insert(settings).values({ farmId, key: RULES_KEY, value: rules }).onConflictDoNothing();
  return rules;
}

export async function saveNaitRules(farmId: string, patch: Partial<NaitRules>): Promise<NaitRules> {
  const rules = { ...(await naitRules(farmId)), ...patch };
  await db.update(settings).set({ value: rules, updatedAt: new Date() })
    .where(and(eq(settings.farmId, farmId), eq(settings.key, RULES_KEY)));
  await syncNaitQueue(farmId);
  return rules;
}

export function rulesWithSources(rules: NaitRules) {
  return {
    rules,
    readOn: NAIT_SOURCES_READ_ON,
    sources: NAIT_SOURCES,
    ruleSources: RULE_SOURCES,
  };
}

/** The status and due day of a movement or death saved now (A2 saves them itself; the sync keeps them right) */
export function eventDeadline(kind: string, date: string, rules: NaitRules): { status: NaitStatus; dueOn: string | null } {
  if (kind === 'works' && rules.processorRecordsWorks) return { status: 'by_processor', dueOn: null };
  if (kind === 'death' || kind === 'rations') return { status: 'pending', dueOn: deathDue(date, rules) };
  return { status: 'pending', dueOn: movementDue(date, rules) };
}

// ----- What the farm owes NAIT, from its records -----

type Kind = 'register' | 'sale' | 'works' | 'transfer_out' | 'death' | 'rations' | 'purchase' | 'transfer_in';
const DEPARTURE_KIND: Record<string, { kind: Kind; action: NaitAction }> = {
  'Sold': { kind: 'sale', action: 'transfer_out' },
  'Sent to works': { kind: 'works', action: 'transfer_out' },
  'Transferred out': { kind: 'transfer_out', action: 'transfer_out' },
  'Died': { kind: 'death', action: 'death' },
  'Killed for rations': { kind: 'rations', action: 'death' },
};
const ARRIVAL_KIND: Record<string, Kind> = { purchased: 'purchase', transferred_in: 'transfer_in' };

interface Wanted {
  animalId: string;
  action: NaitAction;
  eventKey: string;
  kind: Kind;
  eventDate: string | null;
  dueOn: string | null;
  status: NaitStatus;
  basis?: RegistrationBasis;
  responsible: string | null;
}

/**
 * Brings the farm's NAIT queue up to date with its records: adds what's owed, moves due dates when
 * a record changes, and cancels actions whose record was undone. Births and moves before the farm's
 * "track from" day are taken as done.
 */
export async function syncNaitQueue(farmId: string) {
  const rules = await naitRules(farmId);
  const trackFrom = rules.trackFrom ?? '0000-01-01';

  const herd = await db.select({
    id: animals.id, visualId: animals.visualId, eid: animals.eid, lifetimeId: animals.lifetimeId,
    dateOfBirth: animals.dateOfBirth, arrival: animals.arrival, startDate: animals.startDate,
    dateRemoved: animals.dateRemoved, removalFate: animals.removalFate, createdAt: animals.createdAt,
  }).from(animals).where(and(eq(animals.farmId, farmId), isNull(animals.deletedAt)));

  const [calves, tagged, registered, existing] = await Promise.all([
    db.select({ calfId: calvingRecords.calfId, calvingDate: calvingRecords.calvingDate, recordedBy: calvingRecords.recordedBy })
      .from(calvingRecords).where(and(eq(calvingRecords.farmId, farmId), isNotNull(calvingRecords.calfId))),
    // The day each animal's electronic or lifetime tag was first put in
    db.select({ animalId: animalTagHistory.animalId, firstOn: sql<string>`min(${animalTagHistory.changeDate})::text` })
      .from(animalTagHistory)
      .where(and(eq(animalTagHistory.farmId, farmId), inArray(animalTagHistory.tagType, ['eid', 'lifetime_id']), isNull(animalTagHistory.oldValue)))
      .groupBy(animalTagHistory.animalId),
    db.select({ animalId: naitRecords.animalId }).from(naitRecords)
      .where(and(eq(naitRecords.farmId, farmId), eq(naitRecords.status, 'registered'))),
    db.select().from(naitQueue).where(and(eq(naitQueue.farmId, farmId), sql`${naitQueue.payload} ? 'eventKey'`)),
  ]);
  const calfOf = new Map(calves.map(c => [c.calfId!, c]));
  const taggedOn = new Map(tagged.map(t => [t.animalId, t.firstOn]));
  const isRegistered = new Set(registered.map(r => r.animalId));
  for (const q of existing) if (q.actionType === 'register' && q.status === 'sent' && q.animalId) isRegistered.add(q.animalId);

  const wanted: Wanted[] = [];
  for (const a of herd) {
    const departure = a.removalFate ? DEPARTURE_KIND[a.removalFate] : undefined;
    const movesOff = departure?.action === 'transfer_out' ? a.dateRemoved : null;

    // Born here: registered within 7 days of tagging (shared/nait-rules.ts)
    const calf = calfOf.get(a.id);
    const born = a.arrival === 'born' || !!calf;
    const birth = a.dateOfBirth ?? calf?.calvingDate ?? null;
    const diedHere = departure?.action === 'death';
    if (born && !isRegistered.has(a.id) && !diedHere
      && (birth ? birth >= trackFrom : a.createdAt.toISOString().slice(0, 10) >= trackFrom)) {
      const due = registrationDue({ dateOfBirth: birth, taggedOn: taggedOn.get(a.id), movesOffOn: movesOff }, rules);
      wanted.push({
        animalId: a.id, action: 'register', eventKey: 'register', kind: 'register', eventDate: birth,
        dueOn: due.dueOn, basis: due.basis, status: 'pending', responsible: calf?.recordedBy ?? null,
      });
    }

    // Leaving: a sending movement, or a death to declare
    if (departure && a.dateRemoved && a.dateRemoved >= trackFrom) {
      const byProcessor = departure.kind === 'works' && rules.processorRecordsWorks;
      wanted.push({
        animalId: a.id, action: departure.action, eventKey: `${departure.kind}:${a.dateRemoved}`, kind: departure.kind,
        eventDate: a.dateRemoved,
        dueOn: byProcessor ? null : departure.action === 'death' ? deathDue(a.dateRemoved, rules) : movementDue(a.dateRemoved, rules),
        status: byProcessor ? 'by_processor' : 'pending', responsible: null,
      });
    }

    // Arriving: a receiving movement
    const arrivalKind = a.arrival ? ARRIVAL_KIND[a.arrival] : undefined;
    if (arrivalKind && a.startDate && a.startDate >= trackFrom) {
      wanted.push({
        animalId: a.id, action: 'transfer_in', eventKey: `${arrivalKind}:${a.startDate}`, kind: arrivalKind,
        eventDate: a.startDate, dueOn: movementDue(a.startDate, rules), status: 'pending', responsible: null,
      });
    }
  }

  // The other party's NAIT number and ASD, from the stock movement the event made (A2)
  const moves = wanted.some(w => w.action !== 'register')
    ? await db.select({
      animalId: stockTransactions.animalId, date: stockTransactions.date,
      otherParty: sql<string | null>`coalesce(${stockTransactions.toLocation}, ${stockTransactions.fromLocation})`,
      otherPartyNait: stockTransactions.otherPartyNait, asdNumber: stockTransactions.asdNumber,
    }).from(stockTransactions).where(and(
      eq(stockTransactions.farmId, farmId), isNotNull(stockTransactions.animalId), isNull(stockTransactions.deletedAt),
    ))
    : [];
  const moveOf = new Map(moves.map(m => [`${m.animalId}|${m.date}`, m]));

  const keyOf = (animalId: string | null, action: string, eventKey: string) => `${animalId}|${action}|${eventKey}`;
  const have = new Map(existing.map(q => [keyOf(q.animalId, q.actionType, (q.payload as any).eventKey), q]));
  const result = { added: 0, updated: 0, cancelled: 0 };
  const wantedKeys = new Set<string>();

  for (const w of wanted) {
    const key = keyOf(w.animalId, w.action, w.eventKey);
    wantedKeys.add(key);
    const move = w.eventDate ? moveOf.get(`${w.animalId}|${w.eventDate}`) : undefined;
    const q = have.get(key);
    if (!q) {
      await db.insert(naitQueue).values({
        farmId, animalId: w.animalId, actionType: w.action, status: w.status, eventDate: w.eventDate, dueOn: w.dueOn,
        responsibleUserId: w.responsible,
        payload: {
          eventKey: w.eventKey, event: w.kind, date: w.eventDate, basis: w.basis ?? null,
          otherParty: move?.otherParty ?? null, otherPartyNait: move?.otherPartyNait ?? null, asdNumber: move?.asdNumber ?? null,
        },
      }).onConflictDoNothing();
      result.added++;
      continue;
    }
    if (q.status === 'sent') continue;
    const payload = q.payload as Record<string, unknown>;
    const fill = {
      otherParty: payload.otherParty ?? move?.otherParty ?? null,
      otherPartyNait: payload.otherPartyNait ?? move?.otherPartyNait ?? null,
      asdNumber: payload.asdNumber ?? move?.asdNumber ?? null,
      basis: w.basis ?? payload.basis ?? null,
    };
    const status: NaitStatus = q.status === 'cancelled' || q.status === 'by_processor' || w.status === 'by_processor'
      ? w.status : q.status as NaitStatus;
    const changed = q.dueOn !== w.dueOn || q.eventDate !== w.eventDate || status !== q.status
      || Object.entries(fill).some(([k, v]) => payload[k] !== v);
    if (!changed) continue;
    await db.update(naitQueue).set({
      dueOn: w.dueOn, eventDate: w.eventDate, status,
      responsibleUserId: q.responsibleUserId ?? w.responsible,
      // A new deadline is worth a new alert
      overdueNotifiedAt: q.dueOn !== w.dueOn ? null : q.overdueNotifiedAt,
      payload: { ...payload, ...fill }, updatedAt: new Date(),
    }).where(eq(naitQueue.id, q.id));
    result.updated++;
  }

  // Undone: the record no longer makes this action (e.g. a sale taken back). Older ones are left.
  for (const q of existing) {
    if (!q.animalId || (!OPEN_NAIT_STATUSES.includes(q.status as NaitStatus) && q.status !== 'by_processor')) continue;
    if (q.eventDate && q.eventDate < trackFrom) continue;
    const key = keyOf(q.animalId, q.actionType, (q.payload as any).eventKey);
    if (wantedKeys.has(key)) continue;
    // Queued by hand (queueRegistrations): stays until the animal is registered
    if ((q.payload as any).manual && !(q.actionType === 'register' && isRegistered.has(q.animalId))) continue;
    const why = q.actionType === 'register' && isRegistered.has(q.animalId)
      ? 'Recorded as registered' : 'The record it came from has changed';
    await db.update(naitQueue).set({ status: 'cancelled', errorMessage: why, updatedAt: new Date() })
      .where(eq(naitQueue.id, q.id));
    result.cancelled++;
  }
  return result;
}

// ----- The queue as the farm sees it -----

export interface QueueItem {
  id: string; animalId: string | null; animal: string; rfid: string | null; action: string; actionLabel: string;
  event: string | null; status: string; eventDate: string | null; dueOn: string | null; overdue: boolean; daysLeft: number | null;
  basis: string | null; otherParty: string | null; otherPartyNait: string | null; asdNumber: string | null;
  responsibleUserId: string | null; responsible: string | null;
  exportBatchId: string | null; exportedAt: string | null; sentAt: string | null; sentBy: string | null; confirmation: string | null;
  note: string | null;
}

const dayDiff = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export async function naitQueueView(farmId: string, options: { sync?: boolean } = {}) {
  if (options.sync !== false) await syncNaitQueue(farmId);
  const [rules, today, [farm]] = await Promise.all([
    naitRules(farmId), farmToday(farmId),
    db.select({ naitNumber: farms.naitNumber }).from(farms).where(eq(farms.id, farmId)),
  ]);
  const rows = await db.select({
    q: naitQueue,
    animal: { visualId: animals.visualId, lifetimeId: animals.lifetimeId, eid: animals.eid },
  }).from(naitQueue).leftJoin(animals, eq(naitQueue.animalId, animals.id))
    .where(eq(naitQueue.farmId, farmId));
  const people = await db.select({ id: users.id, name: users.name, email: users.email }).from(users)
    .innerJoin(farmMembers, and(eq(farmMembers.userId, users.id), eq(farmMembers.farmId, farmId)));
  const nameOf = new Map(people.map(p => [p.id, p.name || p.email]));

  const items: QueueItem[] = rows.map(({ q, animal }) => {
    const p = q.payload as Record<string, any>;
    const open = OPEN_NAIT_STATUSES.includes(q.status as NaitStatus);
    return {
      id: q.id, animalId: q.animalId, animal: animal ? label(animal) : 'animal', rfid: rfidNumber(animal?.eid),
      action: q.actionType, actionLabel: NAIT_ACTIONS[q.actionType as NaitAction] ?? q.actionType.replace(/_/g, ' '),
      event: p.event ?? null, status: q.status, eventDate: q.eventDate, dueOn: q.dueOn,
      overdue: open && !!q.dueOn && q.dueOn < today, daysLeft: open && q.dueOn ? dayDiff(today, q.dueOn) : null,
      basis: p.basis ?? null, otherParty: p.otherParty ?? null, otherPartyNait: p.otherPartyNait ?? null, asdNumber: p.asdNumber ?? null,
      responsibleUserId: q.responsibleUserId, responsible: q.responsibleUserId ? nameOf.get(q.responsibleUserId) ?? null : null,
      exportBatchId: q.exportBatchId, exportedAt: q.exportedAt?.toISOString() ?? null,
      sentAt: q.sentAt?.toISOString() ?? null, sentBy: q.sentBy ? nameOf.get(q.sentBy) ?? null : null, confirmation: q.confirmation,
      note: q.errorMessage,
    };
  }).sort((a, b) => (a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999') || (a.eventDate ?? '').localeCompare(b.eventDate ?? ''));

  const open = items.filter(i => OPEN_NAIT_STATUSES.includes(i.status as NaitStatus));
  return {
    today, farmNaitNumber: farm?.naitNumber ?? null,
    counts: {
      open: open.length, overdue: open.filter(i => i.overdue).length,
      dueSoon: open.filter(i => !i.overdue && i.daysLeft != null && i.daysLeft <= 2).length,
      exported: items.filter(i => i.status === 'exported').length,
      sent: items.filter(i => i.status === 'sent').length,
    },
    items,
    people: people.map(p => ({ id: p.id, name: p.name || p.email })),
    ...rulesWithSources(rules),
  };
}

// ----- Files for NAIT -----

export interface ExportGroup {
  key: string; action: NaitAction; title: string;
  // What to type into NAIT's web form for this file
  form: { label: string; value: string | null }[];
  rfids: string[];
  // In the group but without a 15-digit RFID number, so not in the file
  noRfid: { id: string; animal: string }[];
  itemIds: string[];
  fileName: string;
}

const monthYear = (day: string | null) => (day ? new Date(`${day}T00:00:00Z`).toLocaleDateString('en-NZ', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : null);

/** NAIT's tag file: one column of RFID numbers, no heading (OSPRI's tag file guide) */
export const tagFileCsv = (rfids: string[]) => rfids.map(r => `${r}\r\n`).join('');

function groupsFor(items: QueueItem[], farmNaitNumber: string | null): ExportGroup[] {
  const groups = new Map<string, ExportGroup>();
  for (const i of items) {
    if (i.action === 'death') continue; // declared in NAIT itself; there's no tag file for it here
    const action = i.action as NaitAction;
    let key: string; let title: string; let form: ExportGroup['form'];
    if (action === 'register') {
      const born = monthYear(i.eventDate);
      key = `register|${i.eventDate?.slice(0, 7) ?? 'unknown'}`;
      title = `Register calves born ${born ?? '(no date of birth)'}`;
      form = [
        { label: 'NAIT number of birth', value: farmNaitNumber },
        { label: 'Month and year of birth', value: born },
        { label: 'Production type', value: null },
      ];
    } else {
      key = `${action}|${i.otherPartyNait ?? ''}|${i.eventDate}`;
      title = `${action === 'transfer_out' ? 'Sending' : 'Receiving'} movement on ${i.eventDate}`;
      form = [
        { label: 'Sending or receiving', value: action === 'transfer_out' ? 'Sending' : 'Receiving' },
        { label: 'Other NAIT number', value: i.otherPartyNait },
        { label: 'Date the movement took place', value: i.eventDate },
      ];
    }
    let g = groups.get(key);
    if (!g) {
      const n = groups.size + 1;
      g = { key, action, title, form, rfids: [], noRfid: [], itemIds: [], fileName: `nait-${action.replace('_', '-')}-${i.eventDate ?? 'undated'}-${n}.csv` };
      groups.set(key, g);
    }
    g.itemIds.push(i.id);
    if (i.rfid) { if (!g.rfids.includes(i.rfid)) g.rfids.push(i.rfid); } else g.noRfid.push({ id: i.id, animal: i.animal });
  }
  return Array.from(groups.values());
}

/** Puts open actions into NAIT's files and marks them exported (waiting for NAIT's confirmation) */
export async function exportNait(farmId: string, ids: string[]) {
  const view = await naitQueueView(farmId);
  const chosen = view.items.filter(i => ids.includes(i.id));
  if (chosen.length !== ids.length) throw new NaitError('Some of those actions weren’t found', 404);
  const notOpen = chosen.filter(i => !OPEN_NAIT_STATUSES.includes(i.status as NaitStatus));
  if (notOpen.length) throw new NaitError(`${notOpen.length} of those ${notOpen.length === 1 ? 'is' : 'are'} not waiting to be sent`, 409);
  const groups = groupsFor(chosen, view.farmNaitNumber);
  const inFiles = groups.flatMap(g => g.itemIds.filter(id => !g.noRfid.some(n => n.id === id)));
  const batchId = randomUUID();
  if (inFiles.length) {
    await db.update(naitQueue).set({ status: 'exported', exportBatchId: batchId, exportedAt: new Date(), updatedAt: new Date() })
      .where(and(eq(naitQueue.farmId, farmId), inArray(naitQueue.id, inFiles)));
  }
  return { batchId, groups, deaths: chosen.filter(i => i.action === 'death').map(i => ({ id: i.id, animal: i.animal, eventDate: i.eventDate })) };
}

/** A file made earlier, again */
export async function exportedBatch(farmId: string, batchId: string) {
  const view = await naitQueueView(farmId, { sync: false });
  const items = view.items.filter(i => i.exportBatchId === batchId);
  if (!items.length) throw new NaitError('Export not found', 404);
  return { batchId, groups: groupsFor(items, view.farmNaitNumber) };
}

// ----- Sent -----

export async function markSent(farmId: string, userId: string, ids: string[], confirmation: string, sentOn?: string | null) {
  const rows = await db.select().from(naitQueue).where(and(eq(naitQueue.farmId, farmId), inArray(naitQueue.id, ids)));
  if (rows.length !== ids.length) throw new NaitError('Some of those actions weren’t found', 404);
  const notOpen = rows.filter(r => !OPEN_NAIT_STATUSES.includes(r.status as NaitStatus));
  if (notOpen.length) throw new NaitError(`${notOpen.length} of those ${notOpen.length === 1 ? 'isn’t' : 'aren’t'} waiting to be sent`, 409);
  const sentAt = sentOn ? new Date(`${sentOn}T12:00:00Z`) : new Date();
  await db.update(naitQueue).set({
    status: 'sent', sentAt, sentBy: userId, confirmation: confirmation.trim(), errorMessage: null, updatedAt: new Date(),
  }).where(and(eq(naitQueue.farmId, farmId), inArray(naitQueue.id, ids)));

  // A registration NAIT confirmed: the animal is registered
  const registeredAnimals = rows.filter(r => r.actionType === 'register' && r.animalId).map(r => r.animalId!);
  if (registeredAnimals.length) {
    const herd = await db.select({ id: animals.id, eid: animals.eid, lifetimeId: animals.lifetimeId }).from(animals)
      .where(and(eq(animals.farmId, farmId), inArray(animals.id, registeredAnimals)));
    const day = (sentOn ?? (await farmToday(farmId)));
    for (const a of herd) {
      const [record] = await db.select({ id: naitRecords.id }).from(naitRecords)
        .where(and(eq(naitRecords.farmId, farmId), eq(naitRecords.animalId, a.id)));
      const tag = rfidNumber(a.eid) ?? a.lifetimeId ?? a.eid ?? 'unknown';
      if (record) {
        await db.update(naitRecords).set({ status: 'registered', naitTag: tag, lastSyncDate: day, updatedAt: new Date() })
          .where(eq(naitRecords.id, record.id));
      } else {
        await db.insert(naitRecords).values({ farmId, animalId: a.id, naitTag: tag, registrationDate: day, status: 'registered', lastSyncDate: day });
      }
    }
  }
  return { sent: rows.length };
}

/** Taken back to "to do" (marked sent by mistake) */
export async function unmarkSent(farmId: string, id: string) {
  const [row] = await db.select().from(naitQueue).where(and(eq(naitQueue.farmId, farmId), eq(naitQueue.id, id)));
  if (!row) throw new NaitError('Not found', 404);
  if (row.status !== 'sent') throw new NaitError('It isn’t marked sent', 409);
  await db.update(naitQueue).set({
    status: 'pending', sentAt: null, sentBy: null, confirmation: null, overdueNotifiedAt: null, updatedAt: new Date(),
  }).where(eq(naitQueue.id, id));
  if (row.actionType === 'register' && row.animalId) {
    await db.update(naitRecords).set({ status: 'pending', updatedAt: new Date() })
      .where(and(eq(naitRecords.farmId, farmId), eq(naitRecords.animalId, row.animalId)));
  }
  await syncNaitQueue(farmId);
}

export async function setResponsible(farmId: string, ids: string[], userId: string | null) {
  if (userId) {
    const members = await listFarmUserIds(farmId);
    if (!members.includes(userId)) throw new NaitError('That person isn’t on this farm', 400);
  }
  await db.update(naitQueue).set({ responsibleUserId: userId, updatedAt: new Date() })
    .where(and(eq(naitQueue.farmId, farmId), inArray(naitQueue.id, ids)));
}

/** Registering animals by hand: e.g. calves born before Pulse started tracking */
export async function queueRegistrations(farmId: string, userId: string, animalIds: string[]) {
  const rules = await naitRules(farmId);
  const herd = await db.select({ id: animals.id, dateOfBirth: animals.dateOfBirth })
    .from(animals).where(and(eq(animals.farmId, farmId), inArray(animals.id, animalIds), isNull(animals.deletedAt)));
  if (herd.length !== animalIds.length) throw new NaitError('Some of those animals weren’t found', 404);
  const tags = await db.select({ animalId: animalTagHistory.animalId, firstOn: sql<string>`min(${animalTagHistory.changeDate})::text` })
    .from(animalTagHistory)
    .where(and(eq(animalTagHistory.farmId, farmId), inArray(animalTagHistory.animalId, animalIds), inArray(animalTagHistory.tagType, ['eid', 'lifetime_id']), isNull(animalTagHistory.oldValue)))
    .groupBy(animalTagHistory.animalId);
  const taggedOn = new Map(tags.map(t => [t.animalId, t.firstOn]));
  const rows = herd.map(a => {
    const due = registrationDue({ dateOfBirth: a.dateOfBirth, taggedOn: taggedOn.get(a.id) }, rules);
    return {
      farmId, animalId: a.id, actionType: 'register', status: 'pending', eventDate: a.dateOfBirth, dueOn: due.dueOn,
      responsibleUserId: userId, payload: { eventKey: 'register', event: 'register', date: a.dateOfBirth, basis: due.basis, manual: true },
    };
  });
  // One cancelled earlier is taken up again
  const earlier = await db.select().from(naitQueue).where(and(
    eq(naitQueue.farmId, farmId), inArray(naitQueue.animalId, animalIds), eq(naitQueue.actionType, 'register'),
    sql`${naitQueue.payload}->>'eventKey' = 'register'`,
  ));
  let reopened = 0;
  for (const q of earlier.filter(e => e.status === 'cancelled')) {
    const row = rows.find(r => r.animalId === q.animalId)!;
    await db.update(naitQueue).set({
      status: 'pending', dueOn: row.dueOn, eventDate: row.eventDate, errorMessage: null, overdueNotifiedAt: null,
      responsibleUserId: q.responsibleUserId ?? userId, payload: { ...(q.payload as object), ...row.payload }, updatedAt: new Date(),
    }).where(eq(naitQueue.id, q.id));
    reopened++;
  }
  const fresh = rows.filter(r => !earlier.some(e => e.animalId === r.animalId));
  const added = fresh.length ? await db.insert(naitQueue).values(fresh).onConflictDoNothing().returning({ id: naitQueue.id }) : [];
  return { queued: added.length + reopened, alreadyQueued: rows.length - added.length - reopened };
}

// ----- Overdue alerts -----

/** Once per action: the owners and the person responsible hear when a NAIT action passes its due day */
export async function runNaitReminders(now = new Date(), onlyFarms?: string[]) {
  const farmRows = await db.select({ id: farms.id }).from(farms)
    .where(and(eq(farms.isActive, true), onlyFarms ? inArray(farms.id, onlyFarms) : undefined));
  let alerted = 0;
  for (const farm of farmRows) {
    try {
      await syncNaitQueue(farm.id);
      const today = await farmToday(farm.id);
      const due = await db.select().from(naitQueue).where(and(
        eq(naitQueue.farmId, farm.id), inArray(naitQueue.status, OPEN_NAIT_STATUSES),
        isNotNull(naitQueue.dueOn), sql`${naitQueue.dueOn} < ${today}`, isNull(naitQueue.overdueNotifiedAt),
      ));
      if (!due.length) continue;
      const owners = await listFarmUserIds(farm.id, ['owner']);
      const responsible = due.map(d => d.responsibleUserId).filter((id): id is string => !!id);
      const byAction = Object.entries(due.reduce<Record<string, number>>((m, d) => {
        const l = (NAIT_ACTIONS[d.actionType as NaitAction] ?? d.actionType).toLowerCase();
        return { ...m, [l]: (m[l] ?? 0) + 1 };
      }, {})).map(([l, n]) => `${n} ${l}${n === 1 ? '' : 's'}`).join(', ');
      await notifyUsers(Array.from(new Set([...owners, ...responsible])), {
        type: 'nait_overdue',
        title: 'NAIT overdue',
        message: `${due.length} NAIT action${due.length === 1 ? ' is' : 's are'} past the deadline: ${byAction}`,
        farmId: farm.id,
        link: '/app/nait',
        priority: 'high',
        metadata: { naitQueueIds: due.map(d => d.id) },
      });
      await db.update(naitQueue).set({ overdueNotifiedAt: now })
        .where(inArray(naitQueue.id, due.map(d => d.id)));
      alerted += due.length;
    } catch (error) {
      logger.error({ err: error, farmId: farm.id }, 'NAIT reminders failed for a farm');
    }
  }
  return { alerted };
}
