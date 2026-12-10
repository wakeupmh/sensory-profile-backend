import dns from 'node:dns/promises';
import net from 'node:net';
import webpush from 'web-push';
import { ServiceUnavailableError, ValidationError } from '../utils/errors/CustomErrors';
import { isAllowedPushEndpointUrl } from '../../interfaces/http/validations/pushSubscriptionValidation';

function isBlockedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

function isBlockedIP(address: string): boolean {
  const normalized = address.toLowerCase();
  if (net.isIPv4(normalized)) return isBlockedIPv4(normalized);
  if (!net.isIPv6(normalized)) return true;

  if (normalized === '::' || normalized === '::1') return true;

  // IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (normalized.startsWith('::ffff:')) {
    const rest = normalized.slice('::ffff:'.length);
    if (net.isIPv4(rest)) return isBlockedIPv4(rest);
    const hexParts = rest.split(':');
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isBlockedIPv4(ipv4);
      }
    }
    return true;
  }

  const firstHextet = parseInt(normalized.split(':')[0] || '0', 16);
  if (Number.isNaN(firstHextet)) return true;
  if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast

  return false;
}

export interface WebPushPayload {
  title: string;
  body: string;
  url?: string;
}

export interface WebPushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** Thrown when the push service reports the subscription as gone (404/410) — callers should delete the stored subscription. */
export class PushSubscriptionGoneError extends Error {
  constructor() {
    super('Push subscription is no longer valid');
    this.name = 'PushSubscriptionGoneError';
  }
}

/**
 * Thin wrapper around web-push (VAPID). Lazy config mirrors
 * EmailService/S3StorageService — missing VAPID env vars only fail the
 * specific call, not server boot.
 */
export class WebPushService {
  private configured = false;

  getPublicKey(): string {
    const publicKey = process.env.VAPID_PUBLIC_KEY;
    if (!publicKey) {
      throw new ServiceUnavailableError(
        'Serviço de notificações push temporariamente indisponível (VAPID_PUBLIC_KEY não configurada)',
        'web-push',
      );
    }
    return publicKey;
  }

  private ensureConfigured(): void {
    if (this.configured) return;
    const publicKey = process.env.VAPID_PUBLIC_KEY;
    const privateKey = process.env.VAPID_PRIVATE_KEY;
    const subject = process.env.VAPID_SUBJECT;
    if (!publicKey || !privateKey || !subject) {
      throw new ServiceUnavailableError(
        'Serviço de notificações push temporariamente indisponível (VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY/VAPID_SUBJECT não configuradas)',
        'web-push',
      );
    }
    webpush.setVapidDetails(subject, publicKey, privateKey);
    this.configured = true;
  }

  private async assertSafeEndpoint(endpoint: string): Promise<void> {
    if (!isAllowedPushEndpointUrl(endpoint)) {
      throw new ValidationError('Endpoint de notificação push não permitido');
    }
    const hostname = new URL(endpoint).hostname.toLowerCase().replace(/\.$/, '');
    const records = await dns.lookup(hostname, { all: true });
    if (records.length === 0 || records.some((r) => isBlockedIP(r.address))) {
      throw new ValidationError('Endpoint de notificação push bloqueado por política de rede');
    }
  }

  async send(subscription: WebPushSubscriptionInput, payload: WebPushPayload): Promise<void> {
    await this.assertSafeEndpoint(subscription.endpoint);
    this.ensureConfigured();
    try {
      await webpush.sendNotification(subscription, JSON.stringify(payload));
    } catch (e) {
      const statusCode = (e as { statusCode?: number }).statusCode;
      if (statusCode === 404 || statusCode === 410) {
        throw new PushSubscriptionGoneError();
      }
      throw new ServiceUnavailableError(
        'Falha ao enviar notificação push',
        'web-push',
        e instanceof Error ? e : new Error(String(e)),
      );
    }
  }
}
