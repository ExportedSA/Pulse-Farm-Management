// The notice staff read before they turn on location sharing (build guide S3; Privacy Act 2020).
// The wording is the business's own to supply, not Pulse's: until it is set here, location sharing
// can't be turned on for any farm. Changing the wording needs a new version, so everyone already
// sharing is asked to read the new notice before their location is kept again.
//
// Shape: { version: '2027-01', text: '...' }
export const LOCATION_NOTICE: { version: string; text: string } | null = null;
