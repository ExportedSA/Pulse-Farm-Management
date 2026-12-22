// Pulse's assistant (build guide X3). A voice note (typed with the phone's own dictation) or chat
// message becomes draft records, which nothing saves until a person checks and confirms them. Questions
// are answered from the farm's own records, with links to them.
import { z } from 'zod';

export const QUARTERS = ['LF', 'RF', 'LH', 'RH'] as const;
export const QUARTER_NAMES: Record<(typeof QUARTERS)[number], string> = {
  LF: 'Left front', RF: 'Right front', LH: 'Left hind', RH: 'Right hind',
};
export const DRAFT_KINDS = ['treatment', 'heat', 'mating', 'unclear'] as const;

/** What Claude returns for a note: only what was said, nothing guessed */
export const draftRecordSchema = z.object({
  kind: z.enum(DRAFT_KINDS),
  cow_numbers: z.array(z.string()),
  date: z.string().nullable(),          // YYYY-MM-DD; null means today
  time: z.string().nullable(),          // HH:MM, farm time
  condition_code: z.string().nullable(), // from the farm's condition list
  product: z.string().nullable(),        // exactly as on the farm's medicine list
  quarters: z.array(z.enum(QUARTERS)),
  dose_amount: z.number().nullable(),
  dose_unit: z.string().nullable(),
  bull: z.string().nullable(),
  method: z.enum(['ai', 'natural']).nullable(),
  notes: z.string().nullable(),
  unclear: z.array(z.string()),          // what the note didn't say, or Pulse couldn't tell
});
export const draftResponseSchema = z.object({ records: z.array(draftRecordSchema) });
export type DraftRecordRaw = z.infer<typeof draftRecordSchema>;

/** A draft as shown to the person, with cows, condition and product looked up in the farm's records */
export interface RecordDraft {
  kind: (typeof DRAFT_KINDS)[number];
  animals: { cowNumber: string; animalId: string | null }[];
  date: string;
  time: string | null;
  condition: { id: string; code: string | null; name: string } | null;
  product: { id: string; name: string } | null;
  quarters: (typeof QUARTERS)[number][];
  doseAmount: number | null;
  doseUnit: string | null;
  bull: string | null;
  method: 'ai' | 'natural' | null;
  notes: string | null;
  /** Things to check before saving: unclear in the note, or not found in the records */
  checks: string[];
}

export interface DraftResult { text: string; drafts: RecordDraft[] }

export interface AssistantStatus {
  /** The privacy wording is in Pulse and Claude is set up on the server */
  available: boolean;
  enabled: boolean;
  reason: string | null;
  notice: { version: string; text: string } | null;
  acceptedVersion: string | null;
}

export interface AskResult {
  answer: string;
  /** The records the answer was worked out from, as links in Pulse */
  links: { label: string; href: string }[];
}

/** A draft saved after confirmation: which records it made */
export interface SaveResult { saved: { kind: string; id: string; cowNumber: string }[] }
