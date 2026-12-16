import dns from 'node:dns/promises';
import webpush from 'web-push';
import { WebPushService } from '../WebPushService';
import { ValidationError } from '../../utils/errors/CustomErrors';

jest.mock('node:dns/promises', () => ({
  __esModule: true,
  default: {
    lookup: jest.fn(),
  },
}));

jest.mock('web-push', () => ({
  __esModule: true,
  default: {
    setVapidDetails: jest.fn(),
    sendNotification: jest.fn().mockResolvedValue({}),
  },
}));

describe('WebPushService SSRF protection (S5)', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      VAPID_PUBLIC_KEY: 'pub',
      VAPID_PRIVATE_KEY: 'priv',
      VAPID_SUBJECT: 'mailto:test@example.com',
    };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  const payload = { title: 'Test', body: 'Hello' };
  const keys = { p256dh: 'p256dh', auth: 'auth' };

  test('rejects non-allowlisted endpoint without calling DNS or webpush', async () => {
    const service = new WebPushService();
    await expect(
      service.send({ endpoint: 'https://evil.example.com/push', keys }, payload),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(dns.lookup).not.toHaveBeenCalled();
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });

  test.each([
    '127.0.0.1',
    '10.0.0.5',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '::1',
    '::ffff:127.0.0.1',
    'fe80::1',
    'fc00::1',
  ])('blocks endpoint resolving to private/loopback/link-local IP %s', async (ip) => {
    (dns.lookup as jest.Mock).mockResolvedValue([{ address: ip, family: ip.includes(':') ? 6 : 4 }]);
    const service = new WebPushService();
    await expect(
      service.send({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }, payload),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(webpush.sendNotification).not.toHaveBeenCalled();
  });

  test('sends notification when endpoint is allowlisted and resolves to public IP', async () => {
    (dns.lookup as jest.Mock).mockResolvedValue([{ address: '142.250.190.106', family: 4 }]);
    const service = new WebPushService();
    await service.send({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }, payload);
    expect(webpush.sendNotification).toHaveBeenCalledTimes(1);
  });
});

describe('WebPushService public key', () => {
  const originalEnv = process.env;
  afterEach(() => {
    process.env = originalEnv;
  });

  test('returns null, not an outage, when push is not set up', () => {
    process.env = { ...originalEnv, VAPID_PUBLIC_KEY: '' };
    expect(new WebPushService().getPublicKey()).toBeNull();
  });

  test('returns the configured key', () => {
    process.env = { ...originalEnv, VAPID_PUBLIC_KEY: 'pub' };
    expect(new WebPushService().getPublicKey()).toBe('pub');
  });
});
