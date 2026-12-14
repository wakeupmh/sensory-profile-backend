/**
 * Unit tests for notificationPreferencesValidation Zod schemas.
 *
 * updateNotificationPreferencesSchema tests:
 *  1. valid true passes
 *  2. valid false passes
 *  3. missing field fails
 *  4. non-boolean value fails
 */

import { updateNotificationPreferencesSchema } from '../notificationPreferencesValidation';

describe('updateNotificationPreferencesSchema', () => {
  test('reminderEmailsEnabled: true passes', () => {
    const result = updateNotificationPreferencesSchema.safeParse({ reminderEmailsEnabled: true });
    expect(result.success).toBe(true);
  });

  test('reminderEmailsEnabled: false passes', () => {
    const result = updateNotificationPreferencesSchema.safeParse({ reminderEmailsEnabled: false });
    expect(result.success).toBe(true);
  });

  test('missing reminderEmailsEnabled fails', () => {
    const result = updateNotificationPreferencesSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  test('non-boolean value fails', () => {
    const result = updateNotificationPreferencesSchema.safeParse({ reminderEmailsEnabled: 'yes' });
    expect(result.success).toBe(false);
  });
});

describe('updateNotificationPreferencesSchema — modo calmo (calmUntil)', () => {
  const inHours = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

  test('calmUntil dentro de 48 horas passa', () => {
    const result = updateNotificationPreferencesSchema.safeParse({ calmUntil: inHours(2) });
    expect(result.success).toBe(true);
  });

  test('calmUntil null passa (sai do modo calmo)', () => {
    const result = updateNotificationPreferencesSchema.safeParse({ calmUntil: null });
    expect(result.success).toBe(true);
  });

  test('calmUntil mais de 48 horas à frente é recusado', () => {
    const result = updateNotificationPreferencesSchema.safeParse({ calmUntil: inHours(49) });
    expect(result.success).toBe(false);
  });

  test('calmUntil que não é data ISO é recusado', () => {
    const result = updateNotificationPreferencesSchema.safeParse({ calmUntil: 'amanhã' });
    expect(result.success).toBe(false);
  });

  test('corpo sem nenhum dos dois campos é recusado', () => {
    const result = updateNotificationPreferencesSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  test('só reminderEmailsEnabled continua valendo, sem tocar no modo calmo', () => {
    const result = updateNotificationPreferencesSchema.safeParse({ reminderEmailsEnabled: false });
    expect(result.success).toBe(true);
    expect(result.success && result.data).toEqual({ reminderEmailsEnabled: false });
  });
});
