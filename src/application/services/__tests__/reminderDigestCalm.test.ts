/**
 * O que o resumo diário deixa passar em modo calmo, e o que conta como "calmo
 * agora". Os dois são puros, então não precisam de banco.
 */
import { isMedicationItem } from '../ReminderDigestService';
import { UserProfile } from '../../../domain/entities/UserProfile';
import type { UpcomingReminderItem } from '../UpcomingReminderService';

const NOW = new Date('2026-12-14T12:00:00Z');

function item(overrides: Partial<UpcomingReminderItem>): UpcomingReminderItem {
  return {
    source: 'derived',
    type: 'medical_followup',
    id: 'x',
    childId: 'c',
    title: 't',
    dueAt: NOW.toISOString(),
    resourceType: null,
    resourceId: null,
    ...overrides,
  };
}

function profile(calmUntil: Date | null): UserProfile {
  return new UserProfile({
    userId: 'u',
    email: 'u@example.test',
    reminderEmailsEnabled: true,
    calmUntil,
    createdAt: NOW,
    updatedAt: NOW,
  });
}

describe('isMedicationItem', () => {
  test('só o fim de medicação é remédio', () => {
    expect(isMedicationItem(item({ type: 'medication_ending' }))).toBe(true);
  });

  test('retornos, planos, documentos e lembretes manuais ficam de fora', () => {
    for (const type of ['medical_followup', 'education_review', 'education_plan_end', 'school_followup', 'milestone_target', 'document_expiring', 'custom']) {
      expect(isMedicationItem(item({ type }))).toBe(false);
    }
  });
});

describe('UserProfile.isCalm', () => {
  test('sem calmUntil não está calmo', () => {
    expect(profile(null).isCalm(NOW)).toBe(false);
  });

  test('calmUntil no futuro está calmo; no passado, não', () => {
    expect(profile(new Date(NOW.getTime() + 60_000)).isCalm(NOW)).toBe(true);
    expect(profile(new Date(NOW.getTime() - 60_000)).isCalm(NOW)).toBe(false);
  });

  test('o instante exato já não é calmo', () => {
    expect(profile(NOW).isCalm(NOW)).toBe(false);
  });
});
