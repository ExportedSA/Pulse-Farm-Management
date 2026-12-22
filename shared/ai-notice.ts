// The privacy wording farm owners read before they turn on Pulse's assistant (build guide X3): voice
// or chat notes turned into draft records, and questions answered from the farm's records. Both send
// the note or question, and the records the answer needs, to Anthropic's API (Claude).
//
// The wording is the business's own to supply, reviewed by its lawyer, not Pulse's. Until it is set
// here, the assistant can't be turned on for any farm. A new wording needs a new version, so owners who
// turned it on are asked to read the new one first.
//
// Shape: { version: '2027-01', text: '...' }
export const AI_NOTICE: { version: string; text: string } | null = null;
