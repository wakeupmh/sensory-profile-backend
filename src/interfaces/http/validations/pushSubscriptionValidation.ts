import net from 'node:net';
import { z } from 'zod';

const ALLOWED_EXACT_PUSH_HOSTS = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
]);

const ALLOWED_PUSH_HOST_SUFFIXES = [
  '.push.apple.com',
  '.notify.windows.com',
  '.push.services.mozilla.com',
];

export function isAllowedPushEndpointUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port && parsed.port !== '443') return false;

  const hostname = parsed.hostname.toLowerCase().replace(/\.$/, '');
  if (!hostname) return false;
  if (net.isIP(hostname) !== 0) return false;

  if (ALLOWED_EXACT_PUSH_HOSTS.has(hostname)) return true;
  return ALLOWED_PUSH_HOST_SUFFIXES.some(
    (suffix) => hostname.endsWith(suffix) && hostname.length > suffix.length,
  );
}

const pushEndpointSchema = z
  .string()
  .url()
  .refine(isAllowedPushEndpointUrl, {
    message: 'Endpoint de notificação push não permitido',
  });

// Mirrors the browser's PushSubscription.toJSON() shape exactly, so the
// frontend can POST the object it gets back from pushManager.subscribe()
// without any reshaping.
export const createPushSubscriptionSchema = z.object({
  endpoint: pushEndpointSchema,
  keys: z.object({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
});

export const deletePushSubscriptionSchema = z.object({
  endpoint: z.string().url(),
});
