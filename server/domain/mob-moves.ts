// Mob moves and grazing history (build guide A4).
//
// A mob moves from paddock to paddock as one. Each move closes the mob's stay in the paddock it was
// in (left_at) and opens a stay in the new one, with the mob's head count and stock class at the
// time: the "stay" rows in pasture_movements (no animal, migration 0044). The mob's tagged animals
// get their own rows linked to the stay, so each animal's history and where it is now stay right.
// Grazing reports count stays only, never the animals' rows as well.
//
// From the stays: a paddock's grazing record (which mob, how many, which class, in and out, days),
// and a mob's history. The days-since-grazed map layer (M4) and the grazing days report (L2) read
// the same rows. A move can be backdated (a phone that saved it offline sends its own time), but
// never before the mob's last move, and the last move can be undone.
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { db } from '../db';
import { animalGroupMembers, animalGroups, animals, pastureMovements, pastures } from '@shared/schema';

export class MobMoveError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

const DAY_MS = 86_400_000;
// A phone's clock can be a little ahead of the server's
const CLOCK_SLACK_MS = 5 * 60_000;
const days = (from: Date, to: Date) => Math.round(((to.getTime() - from.getTime()) / DAY_MS) * 10) / 10;

export interface MobOnMap {
  id: string;
  name: string;
  colour: string | null;
  stockClass: string | null;
  head: number;
  tagged: number;
  pastureId: string | null;
  pastureName: string | null;
  inSince: string | null;
  stayId: string | null;
}

/** Head count of each mob: the number entered on the mob, else its tagged animals on the farm now */
async function mobHeads(farmId: string, ids?: string[]) {
  const mobs = await db.select({
    id: animalGroups.id, name: animalGroups.name, colour: animalGroups.color, stockClass: animalGroups.stockClass,
    headCount: animalGroups.headCount, pastureId: animalGroups.currentPastureId,
  }).from(animalGroups).where(and(
    eq(animalGroups.farmId, farmId), eq(animalGroups.isMob, true), isNull(animalGroups.deletedAt),
    ids ? inArray(animalGroups.id, ids) : undefined,
  )).orderBy(asc(animalGroups.name));
  if (!mobs.length) return [];
  const tagged = new Map((await db.select({ groupId: animalGroupMembers.groupId, n: sql<number>`count(*)::int` })
    .from(animalGroupMembers)
    .innerJoin(animals, eq(animals.id, animalGroupMembers.animalId))
    .where(and(inArray(animalGroupMembers.groupId, mobs.map(m => m.id)), eq(animals.status, 'active'), isNull(animals.deletedAt)))
    .groupBy(animalGroupMembers.groupId)).map(r => [r.groupId, Number(r.n)]));
  return mobs.map(m => ({ ...m, tagged: tagged.get(m.id) ?? 0, head: m.headCount ?? tagged.get(m.id) ?? 0 }));
}

/** The farm's mobs, with where each is now and since when */
export async function mobsOnMap(farmId: string): Promise<MobOnMap[]> {
  const mobs = await mobHeads(farmId);
  if (!mobs.length) return [];
  const open = new Map((await db.select({ groupId: pastureMovements.groupId, id: pastureMovements.id, movedAt: pastureMovements.movedAt })
    .from(pastureMovements)
    .where(and(eq(pastureMovements.farmId, farmId), isNull(pastureMovements.animalId), isNull(pastureMovements.leftAt),
      inArray(pastureMovements.groupId, mobs.map(m => m.id)))))
    .map(r => [r.groupId!, r]));
  const names = new Map((await db.select({ id: pastures.id, name: pastures.name }).from(pastures)
    .where(eq(pastures.farmId, farmId))).map(p => [p.id, p.name]));
  return mobs.map(m => {
    const stay = open.get(m.id);
    return {
      id: m.id, name: m.name, colour: m.colour, stockClass: m.stockClass, head: m.head, tagged: m.tagged,
      pastureId: m.pastureId, pastureName: m.pastureId ? names.get(m.pastureId) ?? null : null,
      inSince: stay ? stay.movedAt.toISOString() : null, stayId: stay?.id ?? null,
    };
  });
}

export interface MoveInput { toPastureId: string; movedAt?: string | Date | null; notes?: string | null }

/**
 * Moves a mob into a paddock: closes its stay where it was, opens one in the new paddock with its
 * head count and class, moves its tagged animals with it, and says where it is now
 */
export async function moveMob(farmId: string, userId: string, groupId: string, input: MoveInput, now = new Date()) {
  const movedAt = input.movedAt ? new Date(input.movedAt) : now;
  if (Number.isNaN(movedAt.getTime())) throw new MobMoveError('The move date isn’t a date');
  if (movedAt.getTime() > now.getTime() + CLOCK_SLACK_MS) throw new MobMoveError('A move can’t be in the future');

  return db.transaction(async tx => {
    // One move of a mob at a time
    const [mob] = await tx.select().from(animalGroups)
      .where(and(eq(animalGroups.id, groupId), eq(animalGroups.farmId, farmId), isNull(animalGroups.deletedAt))).for('update');
    if (!mob) throw new MobMoveError('Mob not found', 404);
    if (!mob.isMob) throw new MobMoveError(`${mob.name} is a group, not a mob: mark it as a mob to move it on the map`);
    const [to] = await tx.select({ id: pastures.id, name: pastures.name }).from(pastures)
      .where(and(eq(pastures.id, input.toPastureId), eq(pastures.farmId, farmId), isNull(pastures.deletedAt)));
    if (!to) throw new MobMoveError('Paddock not found', 404);

    const [stay] = await tx.select().from(pastureMovements)
      .where(and(eq(pastureMovements.groupId, groupId), isNull(pastureMovements.animalId), isNull(pastureMovements.leftAt)));
    if (stay && stay.toPastureId === to.id) throw new MobMoveError(`${mob.name} is already in ${to.name}`, 409);
    if (stay && movedAt < stay.movedAt) {
      throw new MobMoveError(`${mob.name} moved into its current paddock on ${stay.movedAt.toISOString()}: a move can’t be before that`, 409);
    }

    const [{ head }] = (await mobHeads(farmId, [groupId]));
    const from = stay?.toPastureId ?? mob.currentPastureId ?? null;
    if (stay) await tx.update(pastureMovements).set({ leftAt: movedAt }).where(eq(pastureMovements.id, stay.id));
    const [opened] = await tx.insert(pastureMovements).values({
      farmId, groupId, animalId: null, fromPastureId: from, toPastureId: to.id, movedAt, movedBy: userId,
      headCount: head, stockClass: mob.stockClass, reason: 'Mob move', notes: input.notes ?? null,
    }).returning();

    // Its tagged animals on the farm move with it, each with its own row linked to the stay
    const members = await tx.select({ id: animals.id, from: animals.currentPastureId }).from(animalGroupMembers)
      .innerJoin(animals, eq(animals.id, animalGroupMembers.animalId))
      .where(and(eq(animalGroupMembers.groupId, groupId), eq(animals.status, 'active'), isNull(animals.deletedAt)));
    if (members.length) {
      await tx.insert(pastureMovements).values(members.map(a => ({
        farmId, groupId, stayId: opened.id, animalId: a.id, fromPastureId: a.from, toPastureId: to.id, movedAt, movedBy: userId, reason: `Moved with ${mob.name}`,
      })));
      await tx.update(animals).set({ currentPastureId: to.id }).where(inArray(animals.id, members.map(a => a.id)));
    }
    await tx.update(animalGroups).set({ currentPastureId: to.id, updatedAt: new Date() }).where(eq(animalGroups.id, groupId));
    return { stay: opened, mob: { id: mob.id, name: mob.name }, from, to, head, animalsMoved: members.length };
  });
}

/**
 * Undoes a mob's last move: its stay and its animals' rows go, and the mob (and its animals) are
 * back in the paddock it came from, its stay there open again
 */
export async function undoMove(farmId: string, stayId: string) {
  return db.transaction(async tx => {
    const [stay] = await tx.select().from(pastureMovements)
      .where(and(eq(pastureMovements.id, stayId), eq(pastureMovements.farmId, farmId), isNull(pastureMovements.animalId)));
    if (!stay || !stay.groupId) throw new MobMoveError('Move not found', 404);
    await tx.select({ id: animalGroups.id }).from(animalGroups).where(eq(animalGroups.id, stay.groupId)).for('update');
    if (stay.leftAt) throw new MobMoveError('Only the mob’s last move can be undone', 409);
    const members = await tx.select({ animalId: pastureMovements.animalId, from: pastureMovements.fromPastureId })
      .from(pastureMovements).where(eq(pastureMovements.stayId, stay.id));
    await tx.delete(pastureMovements).where(eq(pastureMovements.id, stay.id)); // its animals' rows go with it
    // The stay before it is open again
    const [previous] = await tx.select().from(pastureMovements)
      .where(and(eq(pastureMovements.groupId, stay.groupId), isNull(pastureMovements.animalId)))
      .orderBy(desc(pastureMovements.movedAt)).limit(1);
    if (previous) await tx.update(pastureMovements).set({ leftAt: null }).where(eq(pastureMovements.id, previous.id));
    for (const m of members) {
      // Only animals still where this move put them go back
      await tx.update(animals).set({ currentPastureId: m.from })
        .where(and(eq(animals.id, m.animalId!), eq(animals.currentPastureId, stay.toPastureId)));
    }
    await tx.update(animalGroups).set({ currentPastureId: previous?.toPastureId ?? stay.fromPastureId ?? null, updatedAt: new Date() })
      .where(eq(animalGroups.id, stay.groupId));
    return { undone: stay.id, backIn: previous?.toPastureId ?? stay.fromPastureId ?? null };
  });
}

export interface Stay {
  id: string;
  groupId: string;
  mob: string;
  pastureId: string;
  paddock: string;
  fromPastureId: string | null;
  in: string;
  out: string | null;
  days: number;
  head: number | null;
  stockClass: string | null;
  // head × days, when the head count is known
  animalDays: number | null;
  notes: string | null;
  last: boolean;
}

async function stays(farmId: string, where: { groupId?: string; pastureId?: string }, now: Date): Promise<Stay[]> {
  const rows = await db.select({
    id: pastureMovements.id, groupId: pastureMovements.groupId, mob: animalGroups.name,
    pastureId: pastureMovements.toPastureId, paddock: pastures.name, fromPastureId: pastureMovements.fromPastureId,
    movedAt: pastureMovements.movedAt, leftAt: pastureMovements.leftAt, head: pastureMovements.headCount,
    stockClass: pastureMovements.stockClass, notes: pastureMovements.notes,
  }).from(pastureMovements)
    .innerJoin(animalGroups, eq(animalGroups.id, pastureMovements.groupId))
    .innerJoin(pastures, eq(pastures.id, pastureMovements.toPastureId))
    .where(and(
      eq(pastureMovements.farmId, farmId), isNull(pastureMovements.animalId),
      where.groupId ? eq(pastureMovements.groupId, where.groupId) : undefined,
      where.pastureId ? eq(pastureMovements.toPastureId, where.pastureId) : undefined,
    ))
    .orderBy(desc(pastureMovements.movedAt));
  return rows.map(r => {
    const d = days(r.movedAt, r.leftAt ?? now);
    return {
      id: r.id, groupId: r.groupId!, mob: r.mob, pastureId: r.pastureId, paddock: r.paddock, fromPastureId: r.fromPastureId,
      in: r.movedAt.toISOString(), out: r.leftAt ? r.leftAt.toISOString() : null, days: d,
      head: r.head, stockClass: r.stockClass, animalDays: r.head == null ? null : Math.round(r.head * d * 10) / 10,
      notes: r.notes, last: !r.leftAt,
    };
  });
}

/** A mob's history: every paddock it has been in, latest first */
export async function mobHistory(farmId: string, groupId: string, now = new Date()) {
  const [mob] = await mobHeads(farmId, [groupId]);
  if (!mob) throw new MobMoveError('Mob not found', 404);
  return { mob: { id: mob.id, name: mob.name, stockClass: mob.stockClass, head: mob.head }, stays: await stays(farmId, { groupId }, now) };
}

/**
 * A paddock's grazing record: every mob stay in it, latest first, with the days it was grazed and
 * the animal grazing days (head × days)
 */
export async function paddockGrazing(farmId: string, pastureId: string, now = new Date()) {
  const [p] = await db.select({ id: pastures.id, name: pastures.name }).from(pastures)
    .where(and(eq(pastures.id, pastureId), eq(pastures.farmId, farmId)));
  if (!p) throw new MobMoveError('Paddock not found', 404);
  const list = await stays(farmId, { pastureId }, now);
  return {
    paddock: p,
    stays: list,
    grazingNow: list.filter(s => !s.out).map(s => ({ mob: s.mob, head: s.head, since: s.in })),
    lastOut: list.find(s => s.out)?.out ?? null,
  };
}
