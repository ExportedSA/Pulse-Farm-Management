// Outside people's access to a farm (build guide P2): who they are, the area of the farm's records
// each kind sees, and the app pages that area covers. The server's own list of what each kind can
// reach is in server/middleware/guest-access.ts; this list only shapes the app around it.

export const GUEST_KINDS = ['vet', 'accountant', 'auditor', 'consultant', 'family'] as const;
export type GuestKind = typeof GUEST_KINDS[number];

export const GUEST_KIND_INFO: Record<GuestKind, { label: string; area: string }> = {
  vet: { label: 'Vet', area: 'Animals and treatments. Can authorise treatment plans.' },
  accountant: { label: 'Accountant', area: 'The stock report and financials.' },
  auditor: { label: 'Auditor', area: 'The audit pack.' },
  consultant: { label: 'Consultant', area: 'Pasture and land.' },
  family: { label: 'Family', area: 'Everything, read-only.' },
};

/** Where a guest lands, and always may go */
export const GUEST_HOME = '/app/my-access';

/** The app pages each kind can open (each also covers the pages under it); null: every page */
export const GUEST_PAGES: Record<GuestKind, string[] | null> = {
  vet: ['/app/animals', '/app/treatments', '/app/medicines', '/app/veterinary', '/app/vaccination', '/app/health-monitoring',
    '/app/lab-results', '/app/health-analytics', '/app/health', '/app/alerts'],
  accountant: ['/app/stock-reconciliation', '/app/financial'],
  auditor: [],
  consultant: ['/app/pastures', '/app/pasture-walk', '/app/pasture-rotation', '/app/land', '/app/farm-map'],
  family: null,
};

export function guestMayOpen(kind: GuestKind, path: string): boolean {
  if (path === GUEST_HOME) return true;
  const pages = GUEST_PAGES[kind];
  if (pages === null) return true;
  return pages.some(p => path === p || path.startsWith(`${p}/`));
}

/** What /api/guest-access/me says about the signed-in person on their current farm */
export interface MyGuestAccess {
  guest: boolean;
  kind?: GuestKind;
  endsOn?: string;
  active?: boolean;     // false once it has ended or been revoked
  farmName?: string;
}
