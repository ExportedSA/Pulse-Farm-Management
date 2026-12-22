// NAIT deadlines (build guide C1). Each rule is a setting the farm can change, starting from what
// OSPRI publishes. Nothing here is from memory: each default cites the OSPRI page it was read from,
// with the words it rests on. OSPRI's pages don't all agree (one says registered "within six months
// of birth"); the farm chose the tagging and registering rule below on 5 Dec 2026.
//
// Dates are farm days (yyyy-mm-dd). A deadline is the last day the action can be done on: a
// movement on a Monday is due by 11.59pm Wednesday, so it's due on Wednesday.

export interface NaitSource { url: string; title: string; quote: string }

// Read on 5 December 2026
export const NAIT_SOURCES_READ_ON = "2026-12-05";
export const NAIT_SOURCES = {
  tagging: {
    url: "https://www.ospri.co.nz/farmers-and-livestock-owners/tracing-farm-animals/tracing-your-animals-introduction",
    title: "OSPRI: Tracing your animals — an introduction",
    quote: "You must apply the tag within 180 days of an animal's birth or before it leaves your farm — whichever comes first.",
  },
  registering: {
    url: "https://www.ospri.co.nz/farmers-and-livestock-owners/tracing-farm-animals/tracing-your-animals-introduction",
    title: "OSPRI: Tracing your animals — an introduction",
    quote: "After they're tagged, you must register your animals in NAIT within 7 days or before you move them off your property — whichever comes first.",
  },
  movements: {
    url: "https://www.ospri.co.nz/farmers-and-livestock-owners/moving-animals/recording-animal-movements",
    title: "OSPRI: Recording animal movements",
    quote: "For example, if an animal arrives on a Monday, the movement must be recorded by 11.59pm Wednesday.",
  },
  processor: {
    url: "https://www.ospri.co.nz/publications-resources/nait-pica-responsibilities",
    title: "OSPRI: NAIT PICA responsibilities",
    quote: "In this case, the accredited entity is responsible for recording the movement on behalf of the sending PICA farmer.",
  },
  deaths: {
    url: "https://www.ospri.co.nz/publications-resources/nait-pica-responsibilities",
    title: "OSPRI: NAIT PICA responsibilities",
    quote: "This includes declaration of livestock death, loss or intended export of NAIT animals",
  },
  tagFile: {
    url: "https://www.ospri.co.nz/farmers-and-livestock-owners/nait-user-guides-for-farmers/user-guides-for-tagging-animals/uploading-tag-files",
    title: "OSPRI: How to upload tag files",
    quote: "the file must be in .CSV format and contain one column of RFID numbers only.",
  },
  movementForm: {
    url: "https://www.ospri.co.nz/farmers-and-livestock-owners/nait-user-guides-for-farmers/user-guides-for-animal-movements/creating-livestock-movement",
    title: "OSPRI: How to create a livestock movement",
    quote: "Enter the other NAIT number and the date that the movement took place.",
  },
} as const satisfies Record<string, NaitSource>;

export interface NaitRules {
  // Tag within this many days of birth (and before it leaves the farm)
  tagWithinDaysOfBirth: number | null;
  // Register within this many days of tagging (and before it moves off)
  registerWithinDaysOfTagging: number | null;
  // A movement is due this many days after the day the animals moved (2: Monday's is due Wednesday)
  movementDaysAfter: number | null;
  // A death or loss: OSPRI's pages give no deadline, so none unless the farm sets one
  deathWithinDays: number | null;
  // Animals sent to the works: the accredited processor records the movement, not the farm
  processorRecordsWorks: boolean;
  // Pulse tracks births and moves from this day; earlier ones are taken as done (set on first use)
  trackFrom: string | null;
}

export const DEFAULT_NAIT_RULES: NaitRules = {
  tagWithinDaysOfBirth: 180,
  registerWithinDaysOfTagging: 7,
  movementDaysAfter: 2,
  deathWithinDays: null,
  processorRecordsWorks: true,
  trackFrom: null,
};

// Which source each rule rests on
export const RULE_SOURCES: Record<Exclude<keyof NaitRules, "trackFrom">, keyof typeof NAIT_SOURCES> = {
  tagWithinDaysOfBirth: "tagging",
  registerWithinDaysOfTagging: "registering",
  movementDaysAfter: "movements",
  deathWithinDays: "deaths",
  processorRecordsWorks: "processor",
};

export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const earliest = (...days: (string | null | undefined)[]) =>
  days.filter((d): d is string => !!d).sort()[0] ?? null;

export type RegistrationBasis = "tagged" | "birth" | "moving off" | "no date of birth";

/**
 * The last day to register an animal born on the farm. Registered within 7 days of tagging when the
 * tagging day is known; otherwise the latest it could lawfully be done (tagged on the last allowed
 * day, then registered within 7 days). Either way, before it moves off the farm.
 */
export function registrationDue(
  a: { dateOfBirth?: string | null; taggedOn?: string | null; movesOffOn?: string | null },
  rules: NaitRules,
): { dueOn: string | null; basis: RegistrationBasis } {
  const reg = rules.registerWithinDaysOfTagging;
  let dueOn: string | null = null;
  let basis: RegistrationBasis = "no date of birth";
  if (a.taggedOn && reg != null) {
    dueOn = addDays(a.taggedOn, reg); basis = "tagged";
  } else if (a.dateOfBirth && rules.tagWithinDaysOfBirth != null) {
    dueOn = addDays(a.dateOfBirth, rules.tagWithinDaysOfBirth + (reg ?? 0)); basis = "birth";
  }
  // "before you move them off your property": due by the day before it leaves
  const beforeMove = a.movesOffOn ? addDays(a.movesOffOn, -1) : null;
  if (beforeMove && (!dueOn || beforeMove < dueOn)) return { dueOn: beforeMove, basis: "moving off" };
  return { dueOn, basis };
}

/** The last day to record a movement in NAIT */
export function movementDue(movedOn: string, rules: NaitRules): string | null {
  return rules.movementDaysAfter == null ? null : addDays(movedOn, rules.movementDaysAfter);
}

/** The last day to declare a death or loss, if the farm has set a deadline */
export function deathDue(diedOn: string, rules: NaitRules): string | null {
  return rules.deathWithinDays == null ? null : addDays(diedOn, rules.deathWithinDays);
}

// ----- The queue -----

export const NAIT_ACTIONS = {
  register: "Register",
  transfer_out: "Sending movement",
  transfer_in: "Receiving movement",
  death: "Death or loss",
} as const;
export type NaitAction = keyof typeof NAIT_ACTIONS;

// pending: to do; exported: in a file, waiting for NAIT's confirmation; sent: NAIT confirmed it;
// by_processor: the processor records it; cancelled: the record it came from was undone
export const NAIT_STATUSES = ["pending", "exported", "sent", "by_processor", "cancelled", "failed"] as const;
export type NaitStatus = (typeof NAIT_STATUSES)[number];
export const OPEN_NAIT_STATUSES: NaitStatus[] = ["pending", "exported", "failed"];

/** An RFID number for the tag file: the 15-digit electronic ID, spaces taken out */
export const rfidNumber = (eid: string | null | undefined) => {
  const digits = (eid ?? "").replace(/\s+/g, "");
  return /^\d{15}$/.test(digits) ? digits : null;
};
