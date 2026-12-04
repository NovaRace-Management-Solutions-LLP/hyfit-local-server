import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { HjudgeKioskGuard } from './hjudge-kiosk.guard';

const contextFor = (headers: Record<string, string>) => {
  const request: Record<string, unknown> = { headers };
  return {
    request,
    context: { switchToHttp: () => ({ getRequest: () => request }) } as never,
  };
};

describe('HjudgeKioskGuard', () => {
  const db = (row: unknown, error?: unknown) => ({
    q1: jest.fn(async () => {
      if (error) throw error;
      return row;
    }),
    q: jest.fn(async () => []),
  });

  it('refuses a request with no kiosk key', async () => {
    const guard = new HjudgeKioskGuard(db(null) as never);
    await expect(guard.canActivate(contextFor({}).context)).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('refuses a replaced or unknown key', async () => {
    const guard = new HjudgeKioskGuard(db(null) as never);
    await expect(
      guard.canActivate(contextFor({ 'x-hyfit-kiosk-key': 'old-key-old-key-old-key-1' }).context),
    ).rejects.toThrow(/replaced/);
  });

  it("takes the event from the key, and stamps the key's use", async () => {
    const fake = db({ id: 'k1', event_id: 'ev-1' });
    const guard = new HjudgeKioskGuard(fake as never);
    const { request, context } = contextFor({ 'x-hyfit-kiosk-key': 'good-key-good-key-good-1' });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.hjudgeKiosk).toEqual({ eventId: 'ev-1', keyId: 'k1' });
    expect(fake.q).toHaveBeenCalled();
  });

  it('says which migration is missing', async () => {
    const guard = new HjudgeKioskGuard(db(null, { code: '42P01' }) as never);
    await expect(
      guard.canActivate(contextFor({ 'x-hyfit-kiosk-key': 'good-key-good-key-good-1' }).context),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
