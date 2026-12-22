// The privacy wording people read before Pulse's assistant is used (build guide X3): voice or chat notes
// turned into draft records, and questions answered from the farm's records. Both send the note or
// question, and the records the answer needs, to Anthropic's API (Claude). Farm owners read it before
// turning the assistant on, and everyone on the farm sees it on the Ask Pulse page.
//
// Drafted 22 Dec 2026 at the user's request (not legal advice; a lawyer's review is still worth having)
// against these sources, as they read that day:
// - Privacy Act 2020, information privacy principles 3 (what people are told when information is
//   collected) and 12 (disclosure overseas, ground (1)(a): authorised after being expressly informed),
//   privacy.org.nz/privacy-principles/3/ and /12/
// - Office of the Privacy Commissioner, "Generative Artificial Intelligence" (15 Jun 2023): tell people
//   how, when and why it's used, before; a person reviews outputs before acting on them
// - Anthropic Commercial Terms (effective 17 Jun 2025: no training on customer content) and Data
//   Processing Addendum (Anthropic is the processor); Anthropic Privacy Center: API inputs and outputs
//   deleted within 30 days except usage-policy flags (up to 2 years) or the law (1 Jul 2026); data
//   stored in the US, traffic routed to the US, Europe, Asia and Australia (15 Jun 2026); Anthropic PBC's
//   address from its privacy policy (effective 10 Dec 2026)
// Re-check those pages when this is changed. What the assistant sends is in server/domain/assistant.ts:
// keep "What is sent" true to it (its lookups send no staff names, contact details or locations).
//
// A new wording needs a new version, so owners who turned it on are asked to read the new one first.
export const AI_NOTICE: { version: string; text: string } | null = {
  version: '2026-12-22',
  text: `Ask Pulse uses Claude, an AI service run by Anthropic PBC, 548 Market St, PMB 90375, San Francisco, CA 94104, United States.

What is sent to Anthropic
When someone on this farm uses Ask Pulse, Pulse sends Anthropic:
- the note or question they type or dictate;
- the farm's medicine list and the MINDA condition list, so a note can be matched to them;
- for a question, the farm records needed to answer it: cow numbers and names, treatments, withholding dates, heats, matings, pasture covers and milk totals.
Pulse doesn't send staff names, contact details or locations from the records. A note or question carries whatever the person types, so please don't put other people's personal details in them.

What it's used for
Only to turn notes into draft records and to answer questions about the farm. A draft isn't saved until a person on the farm has checked it and confirmed it. Answers can be wrong: check them against the linked records before acting on them.

What Anthropic does with it
Anthropic handles it for Pulse under its commercial terms and data processing addendum. Under those terms, Anthropic doesn't use it to train its AI models. Anthropic deletes it within 30 days, unless it needs to keep it longer to enforce its usage policy (up to 2 years for content its safety systems flag) or the law requires it.

It goes overseas
Anthropic stores this information in the United States and may process it in the United States, Europe, Asia or Australia. Anthropic may not be required to protect the information in a way that, overall, provides comparable safeguards to those in New Zealand's Privacy Act 2020. By turning Ask Pulse on, the farm owner authorises Pulse to send the farm's information to Anthropic on that basis, and agrees to make sure the people on the farm who use Ask Pulse have seen this notice. Each person who uses Ask Pulse authorises Pulse to send what they type on the same basis.

It's your choice
Ask Pulse is optional. While it's off, nothing is sent to Anthropic and the rest of Pulse works the same. A farm owner can turn it off at any time on the Ask Pulse page; nothing more is sent after that.

Your rights
You can ask to see, or correct, personal information Pulse holds about you (Privacy Act 2020, information privacy principles 6 and 7). How to contact us is in Pulse's privacy policy. You can also complain to the Office of the Privacy Commissioner, privacy.org.nz.`,
};
