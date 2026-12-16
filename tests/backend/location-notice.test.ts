// Location sharing (build guide S3) can't be turned on until the notice for staff is in Pulse
// (shared/location-notice.ts). The wording is the business's to supply; until then it's refused.
import 'dotenv/config';
import { describe, it, expect } from 'vitest';
import { LOCATION_NOTICE } from '../../shared/location-notice';

describe.skipIf(!process.env.DATABASE_URL)('location sharing notice', () => {
  it('is not in Pulse yet, so sharing stays off', async () => {
    expect(LOCATION_NOTICE).toBeNull();
    const { setLocationSettings } = await import('../../server/domain/safety-live');
    await expect(setLocationSettings('00000000-0000-0000-0000-000000000000', '00000000-0000-0000-0000-000000000000', { enabled: true, retentionDays: 30 }))
      .rejects.toThrow(/notice for staff/);
  });
});
