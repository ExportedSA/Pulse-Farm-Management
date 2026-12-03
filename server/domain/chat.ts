import { db } from '../db';
import { chatChannels, chatChannelMembers, type ChatChannel } from '@shared/schema';
import { eq, and } from 'drizzle-orm';
import { listFarmUserIds } from './farms';

/**
 * Automatically created channels need a creator; use the farm's (first) owner
 */
async function getFarmOwnerId(farmId: string): Promise<string> {
  const [ownerId] = await listFarmUserIds(farmId, ['owner']);
  if (!ownerId) throw new Error(`Farm ${farmId} has no active owner`);
  return ownerId;
}

/**
 * Create or get a context channel for a job
 */
export async function getOrCreateJobChannel(
  jobId: string,
  channelName: string,
  farmId: string,
  createdById?: string
): Promise<ChatChannel> {
  // Check if channel already exists
  const [existingChannel] = await db
    .select()
    .from(chatChannels)
    .where(
      and(
        eq(chatChannels.contextType, 'job'),
        eq(chatChannels.contextId, jobId)
      )
    )
    .limit(1);

  if (existingChannel) {
    return existingChannel;
  }

  // Create new channel
  const [newChannel] = await db
    .insert(chatChannels)
    .values({
      name: channelName,
      type: 'context',
      contextType: 'job',
      contextId: jobId,
      createdBy: createdById ?? await getFarmOwnerId(farmId),
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .returning();

  // Add all active farm staff to the channel
  await addFarmStaffToChannel(newChannel.id, farmId);

  return newChannel;
}

/**
 * Create or get a context channel for an animal
 */
export async function getOrCreateAnimalChannel(
  animalId: string,
  channelName: string,
  farmId: string,
  createdById?: string
): Promise<ChatChannel> {
  // Check if channel already exists
  const [existingChannel] = await db
    .select()
    .from(chatChannels)
    .where(
      and(
        eq(chatChannels.contextType, 'animal'),
        eq(chatChannels.contextId, animalId)
      )
    )
    .limit(1);

  if (existingChannel) {
    return existingChannel;
  }

  // Create new channel
  const [newChannel] = await db
    .insert(chatChannels)
    .values({
      name: channelName,
      type: 'context',
      contextType: 'animal',
      contextId: animalId,
      createdBy: createdById ?? await getFarmOwnerId(farmId),
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .returning();

  // Add all active farm staff to the channel
  await addFarmStaffToChannel(newChannel.id, farmId);

  return newChannel;
}

/**
 * Create or get a context channel for equipment
 */
export async function getOrCreateEquipmentChannel(
  equipmentId: string,
  channelName: string,
  farmId: string,
  createdById?: string
): Promise<ChatChannel> {
  // Check if channel already exists
  const [existingChannel] = await db
    .select()
    .from(chatChannels)
    .where(
      and(
        eq(chatChannels.contextType, 'equipment'),
        eq(chatChannels.contextId, equipmentId)
      )
    )
    .limit(1);

  if (existingChannel) {
    return existingChannel;
  }

  // Create new channel
  const [newChannel] = await db
    .insert(chatChannels)
    .values({
      name: channelName,
      type: 'context',
      contextType: 'equipment',
      contextId: equipmentId,
      createdBy: createdById ?? await getFarmOwnerId(farmId),
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .returning();

  // Add all active farm staff to the channel
  await addFarmStaffToChannel(newChannel.id, farmId);

  return newChannel;
}

/**
 * Create or get the chat channel for a farm asset on the map (a trough, gate, bore, ...)
 */
export async function getOrCreateAssetChannel(
  assetId: string,
  channelName: string,
  farmId: string,
  createdById?: string
): Promise<ChatChannel> {
  const [existingChannel] = await db
    .select()
    .from(chatChannels)
    .where(and(eq(chatChannels.contextType, 'asset'), eq(chatChannels.contextId, assetId), eq(chatChannels.farmId, farmId)))
    .limit(1);
  if (existingChannel) return existingChannel;

  const [newChannel] = await db
    .insert(chatChannels)
    .values({
      farmId,
      name: channelName,
      type: 'context',
      contextType: 'asset',
      contextId: assetId,
      createdBy: createdById ?? await getFarmOwnerId(farmId),
      isActive: true,
    })
    .returning();
  await addFarmStaffToChannel(newChannel.id, farmId);
  return newChannel;
}

/**
 * Add all active farm staff to a channel
 */
async function addFarmStaffToChannel(channelId: string, farmId: string): Promise<void> {
  // Get all active members of the farm
  const farmUsers = (await listFarmUserIds(farmId)).map(id => ({ id }));

  // Add each user to the channel
  for (const user of farmUsers) {
    await db
      .insert(chatChannelMembers)
      .values({
        channelId,
        userId: user.id,
        role: 'member',
        joinedAt: new Date(),
        isMuted: false,
      })
      .onConflictDoNothing(); // Avoid duplicates
  }
}

/**
 * Get a context channel by type and ID
 */
export async function getContextChannel(
  contextType: 'job' | 'animal' | 'equipment',
  contextId: string
): Promise<ChatChannel | null> {
  const [channel] = await db
    .select()
    .from(chatChannels)
    .where(
      and(
        eq(chatChannels.contextType, contextType),
        eq(chatChannels.contextId, contextId)
      )
    )
    .limit(1);

  return channel || null;
}

/**
 * List all context channels for a farm
 */
export async function listContextChannels(farmId: string): Promise<ChatChannel[]> {
  // This is a simplified approach - you'd need to join with users table
  // to filter by farm in a real implementation
  return await db
    .select()
    .from(chatChannels)
    .where(
      and(
        eq(chatChannels.type, 'context'),
        eq(chatChannels.isActive, true)
      )
    )
    .orderBy(chatChannels.lastMessageAt);
}
