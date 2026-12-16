// The biosecurity requirements and declaration a visitor agrees to at check-in (build guide S4).
// This is the wording the visitor sign-in already used.
export const BIOSECURITY_ITEMS = [
  { title: 'Footwear Cleaning', description: 'Clean footwear before entering and leaving farm areas. Use provided cleaning stations' },
  { title: 'No External Food', description: 'Do not bring external food or animal products onto the farm without prior approval' },
  { title: 'Disease Declaration', description: 'Declare if you have been on another farm or had contact with livestock in the last 48 hours' },
] as const;

export const BIOSECURITY_DECLARATION =
  'I declare that I have not been on another farm or had contact with livestock in the last 48 hours, and I will follow all biosecurity protocols.';
