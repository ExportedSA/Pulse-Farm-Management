// Animals arriving and leaving (build guide A2).
//
// One save for each event: a sale, a purchase (with its ASD), a death with its cause, a transfer out
// (to grazing or another farm), or a trip to the works. A save updates the register (each animal's
// status, fate and date, or new animals for an arrival), writes the stock movement for the season
// tally (one movement for the event, made from the register: see syncAnimalMovements), and queues a
// NAIT action per animal with the other party's NAIT number. Pulse can't send NAIT actions itself
// yet (build guide C1): they wait in the queue as "pending" until they're sent.
//
// Saving the same event again changes nothing: animals already recorded as leaving the same way on
// the same day are left as they are, the stock movement is made from the register (one per animal),
// and each NAIT action has a key for the event (migration 0045).
import { randomUUID } from 'crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db';
import { animalGroupMembers, animalGroups, animals, mortalityRecords, naitQueue, stockTransactions } from '@shared/schema';
import { ARRIVALS, DEPARTURES, DEPARTURE_STATUS, STOCK_CLASSES, UNCLASSIFIED, classFor, normaliseTag, type Arrival, type Departure } from '@shared/stock';
import { balanceDateOf, farmToday, syncAnimalMovements } from './stock';
import { eventDeadline, naitRules, syncNaitQueue } from './nait';

export class AnimalEventError extends Error {
  constructor(message: string, public status = 400, public details?: unknown) { super(message); }
}

// ----- Finding the animals: a group, typed cow numbers or scanned tags -----

type Found = {
  id: string; visualId: string | null; eid: string | null; lifetimeId: string | null; status: string;
  sex: string | null; dateOfBirth: string | null; stockClass: string | null; stockClassAsAt: string | null;
};
const label = (a: { visualId: string | null; eid: string | null; lifetimeId: string | null }) => a.visualId || a.lifetimeId || a.eid || 'animal';

/**
 * The farm's animals matching what was typed or scanned: a cow number, EID, lifetime (NAIT) tag or
 * national id. A number that matches more than one animal is listed, not guessed.
 */
export async function resolveAnimals(farmId: string, input: { groupId?: string | null; numbers?: string[]; animalIds?: string[]; includeGone?: boolean }) {
  const herd = await db.select({
    id: animals.id, visualId: animals.visualId, eid: animals.eid, lifetimeId: animals.lifetimeId,
    nationalId: animals.nationalId, cowId: animals.cowId, status: animals.status,
    sex: animals.sex, dateOfBirth: animals.dateOfBirth, stockClass: animals.stockClass, stockClassAsAt: animals.stockClassAsAt,
  }).from(animals).where(and(eq(animals.farmId, farmId), isNull(animals.deletedAt)));
  const onFarm = input.includeGone ? herd : herd.filter(a => a.status === 'active');
  const byKey = new Map<string, typeof herd>();
  for (const a of onFarm) {
    for (const k of Array.from(new Set([a.visualId, a.eid, a.lifetimeId, a.nationalId, a.cowId].map(normaliseTag).filter(Boolean)))) {
      byKey.set(k, [...(byKey.get(k) ?? []), a]);
    }
  }
  const found = new Map<string, Found>();
  const notFound: string[] = [];
  const ambiguous: { typed: string; animals: string[] }[] = [];
  for (const typed of input.numbers ?? []) {
    const hits = byKey.get(normaliseTag(typed)) ?? [];
    if (hits.length === 1) found.set(hits[0].id, hits[0]);
    else if (hits.length > 1) ambiguous.push({ typed, animals: hits.map(label) });
    else notFound.push(typed);
  }
  if (input.groupId) {
    const [group] = await db.select({ id: animalGroups.id }).from(animalGroups)
      .where(and(eq(animalGroups.id, input.groupId), eq(animalGroups.farmId, farmId), isNull(animalGroups.deletedAt)));
    if (!group) throw new AnimalEventError('Group not found', 404);
    const ids = new Set((await db.select({ animalId: animalGroupMembers.animalId }).from(animalGroupMembers)
      .where(eq(animalGroupMembers.groupId, input.groupId))).map(m => m.animalId));
    for (const a of onFarm) if (ids.has(a.id)) found.set(a.id, a);
  }
  if (input.animalIds?.length) {
    const ids = new Set(input.animalIds);
    for (const a of herd) if (ids.has(a.id)) found.set(a.id, a);
  }
  // Each animal's class today, as the stock tally counts it (a stocktake counts one class)
  const [today, balanceDate] = await Promise.all([farmToday(farmId), balanceDateOf(farmId)]);
  return {
    animals: Array.from(found.values()).map(a => ({
      id: a.id, label: label(a), visualId: a.visualId, eid: a.eid, lifetimeId: a.lifetimeId, status: a.status,
      stockClass: classFor(a, today, balanceDate) ?? UNCLASSIFIED,
    })),
    notFound, ambiguous,
  };
}

// ----- Leaving -----

export const DEPARTURE_KINDS = {
  sale: 'Sold',
  works: 'Sent to works',
  death: 'Died',
  transfer_out: 'Transferred out',
} as const satisfies Record<string, Departure>;
export type DepartureKind = keyof typeof DEPARTURE_KINDS;
// Who gets the animals, and so whose NAIT number the movement needs
const NEEDS_OTHER_PARTY: DepartureKind[] = ['sale', 'works', 'transfer_out'];
export const DEATH_CAUSES = ['disease', 'injury', 'calving', 'metabolic', 'unknown', 'culled', 'other'] as const;

export interface DepartureInput {
  kind: DepartureKind;
  date: string;
  animalIds: string[];
  otherParty?: string | null;
  otherPartyNait?: string | null;
  asdNumber?: string | null;
  cause?: typeof DEATH_CAUSES[number] | null;
  causeDetails?: string | null;
  notes?: string | null;
}

const naitAction = (kind: DepartureKind | 'purchase' | 'transfer_in') =>
  kind === 'death' ? 'death' : kind === 'purchase' || kind === 'transfer_in' ? 'transfer_in' : 'transfer_out';

async function checkDate(farmId: string, date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new AnimalEventError('Use a date like 2026-12-04');
  if (date > await farmToday(farmId)) throw new AnimalEventError('The date can’t be in the future');
}

/**
 * Records animals leaving: the register, the stock movement and a NAIT action for each, in one save
 */
export async function recordDeparture(farmId: string, userId: string, input: DepartureInput) {
  const fate = DEPARTURE_KINDS[input.kind];
  if (!fate) throw new AnimalEventError('Choose what happened');
  await checkDate(farmId, input.date);
  if (!input.animalIds.length) throw new AnimalEventError('Choose the animals');
  const otherPartyNait = input.otherPartyNait?.trim() || null;
  if (NEEDS_OTHER_PARTY.includes(input.kind) && !otherPartyNait) {
    throw new AnimalEventError(input.kind === 'works'
      ? 'Add the processor’s NAIT number: the NAIT movement needs it'
      : `Add the NAIT number of ${input.kind === 'sale' ? 'the buyer' : 'where they’re going'}: the NAIT movement needs it`);
  }
  if (input.kind === 'death' && !input.cause) throw new AnimalEventError('Choose the cause of death');

  const ids = Array.from(new Set(input.animalIds));
  const eventKey = `${input.kind}:${input.date}`;
  const deadline = eventDeadline(input.kind, input.date, await naitRules(farmId));
  const result = await db.transaction(async tx => {
    const herd = await tx.select().from(animals)
      .where(and(eq(animals.farmId, farmId), inArray(animals.id, ids), isNull(animals.deletedAt))).for('update');
    if (herd.length !== ids.length) throw new AnimalEventError('Some of these animals aren’t on this farm', 404);
    // Already recorded as leaving this way on this day (a repeat of the same save): left as they are
    const repeat = herd.filter(a => a.status !== 'active' && a.removalFate === fate && a.dateRemoved === input.date);
    const gone = herd.filter(a => a.status !== 'active' && !repeat.includes(a));
    if (gone.length) {
      throw new AnimalEventError(`${gone.length} of these animals have already left the farm`, 409,
        gone.map(a => ({ id: a.id, animal: label(a), left: a.dateRemoved, how: a.removalFate })));
    }
    const leaving = herd.filter(a => a.status === 'active');
    if (leaving.length) {
      await tx.update(animals).set({
        status: DEPARTURE_STATUS[fate], dateRemoved: input.date, removalFate: fate,
        removalReason: input.kind === 'death' ? (input.causeDetails?.trim() || input.cause!).slice(0, 100) : (input.otherParty?.trim() || null)?.slice(0, 100) ?? null,
        currentPastureId: null, updatedAt: new Date(),
      }).where(inArray(animals.id, leaving.map(a => a.id)));
    }
    if (input.kind === 'death') {
      const recorded = new Set((await tx.select({ animalId: mortalityRecords.animalId }).from(mortalityRecords)
        .where(and(inArray(mortalityRecords.animalId, ids), eq(mortalityRecords.deathDate, input.date)))).map(r => r.animalId));
      const toRecord = herd.filter(a => !recorded.has(a.id));
      if (toRecord.length) {
        await tx.insert(mortalityRecords).values(toRecord.map(a => ({
          farmId, animalId: a.id, deathDate: input.date, cause: input.cause!, causeDetails: input.causeDetails?.trim() || null,
          notes: input.notes?.trim() || null, recordedBy: userId,
        })));
      }
    }
    // A NAIT action per animal, once per event
    const queued = await tx.insert(naitQueue).values(herd.map(a => ({
      farmId, animalId: a.id, actionType: naitAction(input.kind), ...deadline, eventDate: input.date, responsibleUserId: userId,
      payload: {
        eventKey, event: input.kind, direction: 'out', date: input.date,
        otherParty: input.otherParty?.trim() || null, otherPartyNait, asdNumber: input.asdNumber?.trim() || null,
        cause: input.kind === 'death' ? input.cause : undefined,
        animal: { visualId: a.visualId, eid: a.eid, lifetimeId: a.lifetimeId, nationalId: a.nationalId },
      },
    }))).onConflictDoNothing().returning({ id: naitQueue.id });
    return { herd, leaving, repeat, queued: queued.length };
  });

  // The stock movement, made from the register, then grouped as one movement with the event's details
  const movementId = await groupMovement(farmId, userId, result.leaving.map(a => a.id), 'departure', {
    otherParty: input.otherParty?.trim() || null, otherPartyNait, asdNumber: input.asdNumber?.trim() || null,
    notes: input.notes?.trim() || null, incoming: false, buyer: input.kind === 'sale',
  });
  // Each NAIT action's due date, from the farm's NAIT rules (C1)
  await syncNaitQueue(farmId);
  return {
    event: input.kind, date: input.date, movementId,
    recorded: result.leaving.length, alreadyRecorded: result.repeat.length, naitQueued: result.queued,
    animals: result.herd.map(a => ({ id: a.id, animal: label(a) })),
  };
}

async function groupMovement(farmId: string, userId: string, animalIds: string[], source: 'arrival' | 'departure', d: {
  otherParty: string | null; otherPartyNait: string | null; asdNumber: string | null; notes: string | null; incoming: boolean; buyer?: boolean; seller?: boolean;
}) {
  await syncAnimalMovements(farmId);
  if (!animalIds.length) return null;
  const movementId = randomUUID();
  await db.update(stockTransactions).set({
    movementId, asdNumber: d.asdNumber, otherPartyNait: d.otherPartyNait,
    fromLocation: d.incoming ? d.otherParty : null, toLocation: d.incoming ? null : d.otherParty,
    buyer: d.buyer ? d.otherParty : null, seller: d.seller ? d.otherParty : null,
    notes: d.notes, description: d.notes, createdBy: userId, updatedAt: new Date(),
  }).where(and(
    eq(stockTransactions.farmId, farmId), inArray(stockTransactions.animalId, animalIds),
    eq(stockTransactions.source, source), isNull(stockTransactions.deletedAt),
  ));
  return movementId;
}

// ----- Arriving -----

export const ARRIVAL_KINDS = { purchase: 'purchased', transfer_in: 'transferred_in' } as const satisfies Record<string, Arrival>;
export type ArrivalKind = keyof typeof ARRIVAL_KINDS;

export interface ArrivingAnimal {
  visualId?: string | null;
  eid?: string | null;
  lifetimeId?: string | null;
  sex?: 'female' | 'male' | null;
  dateOfBirth?: string | null;
  breed?: string | null;
  stockClass?: string | null;
}
export interface ArrivalInput {
  kind: ArrivalKind;
  date: string;
  otherParty?: string | null;
  otherPartyNait?: string | null;
  asdNumber?: string | null;
  notes?: string | null;
  animals: ArrivingAnimal[];
}

/**
 * Records animals arriving (bought, or from another property): new animals in the register, the
 * stock movement and a NAIT action for each, in one save
 */
export async function recordArrival(farmId: string, userId: string, input: ArrivalInput) {
  const arrival = ARRIVAL_KINDS[input.kind];
  if (!arrival) throw new AnimalEventError('Choose how they arrived');
  await checkDate(farmId, input.date);
  const otherPartyNait = input.otherPartyNait?.trim() || null;
  if (!otherPartyNait) throw new AnimalEventError(`Add the NAIT number of ${input.kind === 'purchase' ? 'the seller' : 'where they came from'}: the NAIT movement needs it`);
  if (!input.animals.length) throw new AnimalEventError('Add the animals: scan or type their tags');
  const keyOf = (a: ArrivingAnimal) => [a.eid, a.lifetimeId, a.visualId].map(normaliseTag).filter(Boolean);
  const problems: { row: number; problem: string }[] = [];
  input.animals.forEach((a, i) => {
    if (!keyOf(a).length) problems.push({ row: i + 1, problem: 'Has no tag or cow number' });
    if (a.stockClass && !STOCK_CLASSES.includes(a.stockClass)) problems.push({ row: i + 1, problem: `${a.stockClass} isn’t a stock class` });
    if (a.dateOfBirth && !/^\d{4}-\d{2}-\d{2}$/.test(a.dateOfBirth)) problems.push({ row: i + 1, problem: 'Date of birth should look like 2025-08-01' });
  });
  // The same tag twice in one save
  const seen = new Map<string, number>();
  input.animals.forEach((a, i) => {
    for (const k of [a.eid, a.lifetimeId].map(normaliseTag).filter(Boolean).concat(a.visualId ? [`V:${normaliseTag(a.visualId)}`] : [])) {
      if (seen.has(k)) problems.push({ row: i + 1, problem: `Same tag as row ${seen.get(k)! + 1}` });
      else seen.set(k, i);
    }
  });
  if (problems.length) throw new AnimalEventError('Some animals need fixing', 400, problems);

  const eventKey = `${input.kind}:${input.date}`;
  const deadline = eventDeadline(input.kind, input.date, await naitRules(farmId));
  const result = await db.transaction(async tx => {
    // One arrival save at a time per farm, so two phones sending the same save don't both add animals
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`arrival:${farmId}`}))`);
    const herd = await tx.select().from(animals).where(and(eq(animals.farmId, farmId), isNull(animals.deletedAt)));
    const byTag = new Map<string, typeof herd[number]>();
    for (const h of herd) for (const k of [h.eid, h.lifetimeId].map(normaliseTag).filter(Boolean)) byTag.set(k, h);
    // Cow numbers are reused once an animal has gone, so only animals here now (or from this same
    // event) count
    for (const h of herd) {
      if (h.visualId && (h.status === 'active' || (h.arrival === arrival && h.startDate === input.date))) byTag.set(`V:${normaliseTag(h.visualId)}`, h);
    }
    const repeat: typeof herd = [];
    const clash: { row: number; animal: string; problem: string }[] = [];
    const fresh: { a: ArrivingAnimal; row: number }[] = [];
    input.animals.forEach((a, i) => {
      const match = [a.eid, a.lifetimeId].map(normaliseTag).filter(Boolean).concat(a.visualId ? [`V:${normaliseTag(a.visualId)}`] : [])
        .map(k => byTag.get(k)).find(Boolean);
      if (!match) fresh.push({ a, row: i + 1 });
      else if (match.arrival === arrival && match.startDate === input.date) repeat.push(match);
      else clash.push({ row: i + 1, animal: label(match), problem: match.status === 'active' ? 'Already on the farm' : 'Was on this farm before: animals coming back can’t be recorded here yet' });
    });
    if (clash.length) throw new AnimalEventError(`${clash.length} of these tags are already in the register`, 409, clash);

    const created = fresh.length ? await tx.insert(animals).values(fresh.map(({ a }) => ({
      farmId, visualId: a.visualId?.trim() || null, eid: a.eid?.trim() || null, lifetimeId: a.lifetimeId?.trim() || null,
      sex: a.sex ?? null, dateOfBirth: a.dateOfBirth || null, breed: a.breed?.trim() || null,
      stockClass: a.stockClass || null, stockClassAsAt: a.stockClass ? input.date : null,
      status: 'active' as const, arrival, startDate: input.date,
      origin: input.otherParty?.trim() || null, createdAt: new Date(), updatedAt: new Date(),
    }))).returning() : [];
    const all = [...created, ...repeat];
    const queued = await tx.insert(naitQueue).values(all.map(a => ({
      farmId, animalId: a.id, actionType: naitAction(input.kind), ...deadline, eventDate: input.date, responsibleUserId: userId,
      payload: {
        eventKey, event: input.kind, direction: 'in', date: input.date,
        otherParty: input.otherParty?.trim() || null, otherPartyNait, asdNumber: input.asdNumber?.trim() || null,
        animal: { visualId: a.visualId, eid: a.eid, lifetimeId: a.lifetimeId, nationalId: a.nationalId },
      },
    }))).onConflictDoNothing().returning({ id: naitQueue.id });
    return { created, repeat, queued: queued.length };
  });

  const movementId = await groupMovement(farmId, userId, result.created.map(a => a.id), 'arrival', {
    otherParty: input.otherParty?.trim() || null, otherPartyNait, asdNumber: input.asdNumber?.trim() || null,
    notes: input.notes?.trim() || null, incoming: true, seller: input.kind === 'purchase',
  });
  await syncNaitQueue(farmId);
  return {
    event: input.kind, date: input.date, movementId,
    recorded: result.created.length, alreadyRecorded: result.repeat.length, naitQueued: result.queued,
    animals: [...result.created, ...result.repeat].map(a => ({ id: a.id, animal: label(a) })),
  };
}

export { ARRIVALS, DEPARTURES };
