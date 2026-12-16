/**
 * Privacidade do resumo de lembretes. O push aparece na tela de bloqueio, então
 * não pode carregar nome de criança, remédio, especialidade ou escola. O
 * e-mail pode ter o detalhe, mas o assunto também é genérico.
 */
import { buildDigestEmail, buildDigestPush } from '../ReminderDigestService';
import { UpcomingReminderItem } from '../UpcomingReminderService';

const NOW = new Date(2026, 11, 15, 9, 0, 0); // 15/12/2026, hora local

function item(overrides: Partial<UpcomingReminderItem> = {}): UpcomingReminderItem {
  return {
    source: 'derived',
    type: 'medication_ending',
    id: 'x',
    childId: 'c',
    title: 'Fim da medicação: Risperidona',
    dueAt: new Date(2026, 11, 15, 18, 0, 0).toISOString(),
    resourceType: null,
    resourceId: null,
    ...overrides,
  };
}

describe('buildDigestPush', () => {
  it('um lembrete para hoje: texto genérico, sem o título', () => {
    expect(buildDigestPush([item()], NOW)).toEqual({ title: 'Vela', body: 'Você tem 1 lembrete para hoje.' });
  });

  it('plural correto e "para hoje"', () => {
    const items = [item({ id: 'a' }), item({ id: 'b', title: 'Retorno: Neuropediatra' })];
    expect(buildDigestPush(items, NOW).body).toBe('Você tem 2 lembretes para hoje.');
  });

  it('só de amanhã: "para amanhã"', () => {
    const tomorrow = new Date(2026, 11, 16, 10, 0, 0).toISOString();
    expect(buildDigestPush([item({ dueAt: tomorrow })], NOW).body).toBe('Você tem 1 lembrete para amanhã.');
    expect(buildDigestPush([item({ dueAt: tomorrow }), item({ id: 'z', dueAt: tomorrow })], NOW).body).toBe(
      'Você tem 2 lembretes para amanhã.',
    );
  });

  it('às 22:30 em São Paulo, um lembrete do dia ainda é "para hoje" (em UTC já é amanhã)', () => {
    const lateEvening = new Date('2026-12-16T01:30:00Z'); // 15/12 22:30 BRT
    expect(buildDigestPush([item({ dueAt: '2026-12-15T00:00:00.000Z' })], lateEvening).body).toBe(
      'Você tem 1 lembrete para hoje.',
    );
    expect(buildDigestPush([item({ dueAt: '2026-12-16T00:00:00.000Z' })], lateEvening).body).toBe(
      'Você tem 1 lembrete para amanhã.',
    );
  });

  it('datas misturadas: "nos próximos dias"', () => {
    const later = new Date(2026, 11, 18, 10, 0, 0).toISOString();
    const today = new Date(2026, 11, 15, 10, 0, 0).toISOString();
    expect(buildDigestPush([item({ dueAt: later }), item({ id: 'y', dueAt: today })], NOW).body).toBe(
      'Você tem 2 lembretes nos próximos dias.',
    );
  });

  it('nunca carrega nome de remédio, especialidade, escola ou criança', () => {
    const items = [
      item({ title: 'Fim da medicação: Risperidona' }),
      item({ id: 'b', title: 'Retorno: Neuropediatra', type: 'medical_followup' }),
      item({ id: 'c', title: 'Revisão do PEI: Escola Estrela do Mar', type: 'education_review' }),
    ];
    const { title, body } = buildDigestPush(items, NOW);
    const text = `${title} ${body}`;
    for (const secret of ['Risperidona', 'Neuropediatra', 'Estrela', 'Revisão', 'medicação', 'Retorno']) {
      expect(text).not.toContain(secret);
    }
  });
});

describe('buildDigestEmail (assunto)', () => {
  it('assunto genérico, sem detalhe de saúde', () => {
    const { subject } = buildDigestEmail([item(), item({ id: 'b', title: 'Retorno: Neuropediatra' })]);
    expect(subject).toBe('Você tem 2 lembretes próximos');
    expect(subject).not.toContain('Risperidona');
    expect(subject).not.toContain('Neuropediatra');
  });
});
