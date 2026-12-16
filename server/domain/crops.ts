// Crops and regrassing (build guide L3). A paddock's crop is planned, sown, harvested (any number of
// harvests, in bales or tonnes of dry matter), then finished when the paddock goes back into the
// grazing rotation. From sowing until then it's out of the rotation and the wedge (land.ts). The
// spray, fertiliser and other jobs that go with a crop are ordinary jobs, linked to it.
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db';
import { cropHarvests, jobAssignments, jobs, paddockCropJobs, paddockCrops, pastures } from '@shared/schema';
import { CROP_JOB_KINDS, cropInput, harvestInput } from '@shared/land';
import { LandError } from './land';
import { farmToday } from './stock';
import type { z } from 'zod';

const day = (v: string | null | undefined) => v ?? null;

async function mustCrop(farmId: string, id: string) {
  const [crop] = await db.select().from(paddockCrops).where(and(eq(paddockCrops.id, id), eq(paddockCrops.farmId, farmId)));
  if (!crop) throw new LandError('Crop not found', 404);
  return crop;
}

async function mustPaddock(farmId: string, pastureId: string) {
  const [p] = await db.select({ id: pastures.id, name: pastures.name, deletedAt: pastures.deletedAt }).from(pastures)
    .where(and(eq(pastures.id, pastureId), eq(pastures.farmId, farmId)));
  if (!p || p.deletedAt) throw new LandError('Paddock not found', 404);
  return p;
}

/** The farm's crops, newest first, with their paddock, harvests and jobs */
export async function listCrops(farmId: string) {
  const crops = await db.select({
    crop: paddockCrops, paddock: pastures.name,
  }).from(paddockCrops).innerJoin(pastures, eq(pastures.id, paddockCrops.pastureId))
    .where(eq(paddockCrops.farmId, farmId)).orderBy(desc(paddockCrops.createdAt));
  const ids = crops.map(c => c.crop.id);
  const [harvests, linked] = ids.length ? await Promise.all([
    db.select().from(cropHarvests).where(inArray(cropHarvests.cropId, ids)).orderBy(asc(cropHarvests.harvestedOn)),
    db.select({ cropId: paddockCropJobs.cropId, id: jobs.id, title: jobs.title, status: jobs.status, dueDate: jobs.dueDate, category: jobs.category })
      .from(paddockCropJobs).innerJoin(jobs, eq(jobs.id, paddockCropJobs.jobId)).where(inArray(paddockCropJobs.cropId, ids)),
  ]) : [[], []];
  return crops.map(({ crop, paddock }) => {
    const h = harvests.filter(x => x.cropId === crop.id).map(x => ({
      id: x.id, harvestedOn: x.harvestedOn, amount: Number(x.amount), unit: x.unit,
      kgDmPerBale: x.kgDmPerBale == null ? null : Number(x.kgDmPerBale), notes: x.notes,
      tDm: x.unit === 't DM' ? Number(x.amount) : x.kgDmPerBale == null ? null : Math.round(Number(x.amount) * Number(x.kgDmPerBale) / 100) / 10,
    }));
    return {
      ...crop, paddock, seedRateKgHa: crop.seedRateKgHa == null ? null : Number(crop.seedRateKgHa),
      inGround: crop.status === 'sown' || crop.status === 'harvested',
      harvests: h,
      totalTDm: h.every(x => x.tDm != null) && h.length ? Math.round(h.reduce((s, x) => s + x.tDm!, 0) * 10) / 10 : null,
      totalBales: h.filter(x => x.unit === 'bales').reduce((s, x) => s + x.amount, 0) || null,
      jobs: linked.filter(j => j.cropId === crop.id).map(({ cropId: _c, ...j }) => j),
    };
  });
}

export async function createCrop(farmId: string, userId: string, input: z.input<typeof cropInput>) {
  const v = cropInput.parse(input);
  await mustPaddock(farmId, v.pastureId);
  const [row] = await db.insert(paddockCrops).values({
    farmId, pastureId: v.pastureId, kind: v.kind, crop: v.crop, cultivar: v.cultivar ?? null,
    plannedSowing: day(v.plannedSowing), seedRateKgHa: v.seedRateKgHa == null ? null : String(v.seedRateKgHa),
    cultivation: v.cultivation ?? null, notes: v.notes ?? null, createdBy: userId,
  }).returning();
  return row;
}

export async function updateCrop(farmId: string, id: string, input: unknown) {
  const crop = await mustCrop(farmId, id);
  const v = cropInput.partial().omit({ pastureId: true }).parse(input);
  const [row] = await db.update(paddockCrops).set({
    ...(v.kind !== undefined ? { kind: v.kind } : {}),
    ...(v.crop !== undefined ? { crop: v.crop } : {}),
    ...(v.cultivar !== undefined ? { cultivar: v.cultivar } : {}),
    ...(v.plannedSowing !== undefined ? { plannedSowing: v.plannedSowing } : {}),
    ...(v.seedRateKgHa !== undefined ? { seedRateKgHa: v.seedRateKgHa == null ? null : String(v.seedRateKgHa) } : {}),
    ...(v.cultivation !== undefined ? { cultivation: v.cultivation } : {}),
    ...(v.notes !== undefined ? { notes: v.notes } : {}),
    updatedAt: new Date(),
  }).where(eq(paddockCrops.id, crop.id)).returning();
  return row;
}

/** Sown: the paddock leaves the grazing rotation from this day */
export async function sowCrop(farmId: string, id: string, sownOn: string) {
  const crop = await mustCrop(farmId, id);
  if (crop.status !== 'planned') throw new LandError(`This crop is already ${crop.status}`, 409);
  if (sownOn > await farmToday(farmId)) throw new LandError('The sowing date can’t be in the future');
  const [other] = await db.select({ id: paddockCrops.id, crop: paddockCrops.crop }).from(paddockCrops)
    .where(and(eq(paddockCrops.pastureId, crop.pastureId), inArray(paddockCrops.status, ['sown', 'harvested'])));
  if (other) throw new LandError(`This paddock already has ${other.crop} in the ground. Finish that first.`, 409);
  const [row] = await db.update(paddockCrops).set({ status: 'sown', sownOn, updatedAt: new Date() })
    .where(eq(paddockCrops.id, crop.id)).returning();
  return row;
}

export async function addHarvest(farmId: string, userId: string, id: string, input: z.input<typeof harvestInput>) {
  const crop = await mustCrop(farmId, id);
  const v = harvestInput.parse(input);
  if (crop.status !== 'sown' && crop.status !== 'harvested') throw new LandError('Only a sown crop can be harvested', 409);
  if (crop.sownOn && v.harvestedOn < crop.sownOn) throw new LandError('The harvest can’t be before the sowing date');
  if (v.harvestedOn > await farmToday(farmId)) throw new LandError('The harvest date can’t be in the future');
  if (v.unit === 't DM' && v.kgDmPerBale != null) throw new LandError('kg DM per bale is only for bales');
  return db.transaction(async tx => {
    const [h] = await tx.insert(cropHarvests).values({
      farmId, cropId: crop.id, harvestedOn: v.harvestedOn, amount: String(v.amount), unit: v.unit,
      kgDmPerBale: v.kgDmPerBale == null ? null : String(v.kgDmPerBale), notes: v.notes ?? null, createdBy: userId,
    }).returning();
    await tx.update(paddockCrops).set({ status: 'harvested', updatedAt: new Date() }).where(eq(paddockCrops.id, crop.id));
    return h;
  });
}

export async function deleteHarvest(farmId: string, harvestId: string) {
  const [h] = await db.delete(cropHarvests).where(and(eq(cropHarvests.id, harvestId), eq(cropHarvests.farmId, farmId))).returning();
  if (!h) throw new LandError('Harvest not found', 404);
  const [left] = await db.select({ id: cropHarvests.id }).from(cropHarvests).where(eq(cropHarvests.cropId, h.cropId)).limit(1);
  if (!left) await db.update(paddockCrops).set({ status: 'sown', updatedAt: new Date() })
    .where(and(eq(paddockCrops.id, h.cropId), eq(paddockCrops.status, 'harvested')));
  return h;
}

/** Finished: the paddock goes back into the grazing rotation on this day */
export async function finishCrop(farmId: string, id: string, returnedOn: string) {
  const crop = await mustCrop(farmId, id);
  if (crop.status !== 'sown' && crop.status !== 'harvested') throw new LandError('Only a crop in the ground can be finished', 409);
  if (crop.sownOn && returnedOn < crop.sownOn) throw new LandError('It can’t go back into the rotation before it was sown');
  if (returnedOn > await farmToday(farmId)) throw new LandError('That date is in the future');
  const [row] = await db.update(paddockCrops).set({ status: 'finished', returnedOn, updatedAt: new Date() })
    .where(eq(paddockCrops.id, crop.id)).returning();
  return row;
}

export async function cancelCrop(farmId: string, id: string) {
  const crop = await mustCrop(farmId, id);
  if (crop.status !== 'planned') throw new LandError('Only a planned crop can be cancelled; finish one that’s in the ground', 409);
  const [row] = await db.update(paddockCrops).set({ status: 'cancelled', updatedAt: new Date() }).where(eq(paddockCrops.id, crop.id)).returning();
  return row;
}

const JOB_TITLE: Record<(typeof CROP_JOB_KINDS)[number], string> = {
  spray: 'Spray', fertiliser: 'Fertiliser', cultivation: 'Cultivate', sowing: 'Sow', harvest: 'Harvest', other: 'Crop work',
};

/** A job that goes with the crop (spray, fertiliser, cultivation...), in its paddock, linked to it */
export async function addCropJob(farmId: string, userId: string, id: string, input: { kind: string; dueDate: string; note?: string | null }) {
  const crop = await mustCrop(farmId, id);
  if (!(CROP_JOB_KINDS as readonly string[]).includes(input.kind)) throw new LandError('Pick the kind of job');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate ?? '')) throw new LandError('Give the job a due date');
  if (crop.status === 'finished' || crop.status === 'cancelled') throw new LandError(`This crop is ${crop.status}`, 409);
  const paddock = await mustPaddock(farmId, crop.pastureId);
  const kind = input.kind as (typeof CROP_JOB_KINDS)[number];
  return db.transaction(async tx => {
    const due = new Date(`${input.dueDate}T00:00:00Z`);
    const [job] = await tx.insert(jobs).values({
      farmId, createdById: userId,
      title: `${JOB_TITLE[kind]}: ${crop.crop}${crop.cultivar ? ` (${crop.cultivar})` : ''}, ${paddock.name}`.slice(0, 255),
      description: [`For the ${crop.kind === 'regrass' ? 'regrassing' : 'crop'} in ${paddock.name}.`, input.note].filter(Boolean).join('\n'),
      category: kind === 'spray' || kind === 'fertiliser' ? kind : 'cropping',
      status: 'open', priority: 'medium', pastureId: crop.pastureId, location: paddock.name,
      // Job dates are midnight UTC of the day
      dueDate: due, startDate: due,
      tags: ['Crop'],
    } as any).returning({ id: jobs.id, title: jobs.title, status: jobs.status, dueDate: jobs.dueDate });
    // On the list of whoever made it, as farm plan jobs are
    await tx.insert(jobAssignments).values({ jobId: job.id, userId });
    await tx.insert(paddockCropJobs).values({ farmId, cropId: crop.id, jobId: job.id });
    return job;
  });
}

/** Links a job the farm already has to the crop */
export async function linkCropJob(farmId: string, id: string, jobId: string) {
  const crop = await mustCrop(farmId, id);
  const [job] = await db.select({ id: jobs.id }).from(jobs).where(and(eq(jobs.id, jobId), eq(jobs.farmId, farmId)));
  if (!job) throw new LandError('Job not found', 404);
  await db.insert(paddockCropJobs).values({ farmId, cropId: crop.id, jobId }).onConflictDoNothing();
  return { cropId: crop.id, jobId };
}

export async function unlinkCropJob(farmId: string, id: string, jobId: string) {
  await mustCrop(farmId, id);
  await db.delete(paddockCropJobs).where(and(eq(paddockCropJobs.cropId, id), eq(paddockCropJobs.jobId, jobId), eq(paddockCropJobs.farmId, farmId)));
}
