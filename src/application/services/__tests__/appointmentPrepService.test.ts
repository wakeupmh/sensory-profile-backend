import { AppointmentQuestion, AppointmentQuestionProps } from '../../../domain/entities/AppointmentQuestion';
import { MedicalAppointment, MedicalAppointmentSummary } from '../../../domain/entities/MedicalAppointment';
import { AppointmentQuestionRepository } from '../../../domain/repositories/AppointmentQuestionRepository';
import { MedicalAppointmentRepository } from '../../../domain/repositories/MedicalAppointmentRepository';
import { runWithScope } from '../../../infrastructure/database/requestScope';
import { NotFoundError, ValidationError } from '../../../infrastructure/utils/errors/CustomErrors';
import { ALL_SECTIONS, AppointmentPrepService, isSameProfessional } from '../AppointmentPrepService';

const OWNER = 'owner-1';
const CHILD = '22222222-2222-4222-8222-222222222222';
const APPT = '33333333-3333-4333-8333-333333333333';
const PREV = '44444444-4444-4444-8444-444444444444';
const Q1 = '55555555-5555-4555-8555-555555555555';

function appointment(overrides: Partial<ConstructorParameters<typeof MedicalAppointment>[0]> = {}) {
  return new MedicalAppointment({
    id: APPT, userId: OWNER, authorUserId: null, childId: CHILD,
    doctorName: 'Dra. Ana', specialty: 'Neuropediatria', clinicName: null,
    occurredAt: new Date(Date.now() + 2 * 86400000), summary: null, followUpDate: null, notes: null,
    createdAt: new Date(), updatedAt: new Date(), ...overrides,
  });
}

function question(overrides: Partial<AppointmentQuestionProps> = {}) {
  return new AppointmentQuestion({
    id: Q1, userId: OWNER, authorUserId: null, childId: CHILD, appointmentId: APPT,
    text: 'Ajustar a dose?', answer: null, askedAt: null, position: 0,
    createdAt: new Date(), updatedAt: new Date(), ...overrides,
  });
}

const prevSummary: MedicalAppointmentSummary = {
  id: PREV, childId: CHILD, doctorName: 'dra. ana ', specialty: 'Neuropediatria', clinicName: null,
  occurredAt: new Date(Date.now() - 45 * 86400000), summary: 'Iniciou melatonina', followUpDate: null, createdAt: new Date(),
};

const consolidatedReport = {
  logs: { byType: { sleep: 12, meltdown: 3 }, totalCount: 15 },
  therapy: { sessionCount: 6, byType: { ot: 6 }, activeTherapists: [], recentSessions: [] },
  medical: {
    activeMedications: [{ id: 'm1', name: 'Melatonina', dosage: '1mg', frequency: 'noite', startDate: null }],
    comorbidities: [],
    recentAppointments: [{ id: 'other', specialty: 'Fono', occurredAt: '2026-12-01T10:00:00.000Z', followUpDate: null }],
  },
  assessments: { recent: [{ id: 'a1', instrumentId: 'spm2', completedAt: '2026-12-05T00:00:00.000Z', scoresJson: null }], count: 1 },
};

function setup(opts: { appt?: MedicalAppointment | null; previous?: MedicalAppointmentSummary[]; questions?: AppointmentQuestion[] } = {}) {
  const appts = {
    findById: jest.fn().mockResolvedValue(opts.appt === undefined ? appointment() : opts.appt),
    findAllByUser: jest.fn().mockResolvedValue({ data: opts.previous ?? [], total: 0, page: 1, limit: 100 }),
  } as unknown as jest.Mocked<MedicalAppointmentRepository>;
  const qs = {
    save: jest.fn(async (input) => question({ ...input, authorUserId: input.authorUserId ?? null })),
    findById: jest.fn().mockResolvedValue(question()),
    findAllByAppointment: jest.fn().mockResolvedValue(opts.questions ?? []),
    findAllByAppointmentUnscoped: jest.fn().mockResolvedValue(opts.questions ?? []),
    update: jest.fn(async (_id, _u, input) => question({ askedAt: input.askedAt ?? null })),
    delete: jest.fn().mockResolvedValue(true),
  } as unknown as jest.Mocked<AppointmentQuestionRepository>;
  const pool = {
    query: jest.fn(async (sql: string) => {
      if (sql.includes('FROM goals')) {
        return { rows: [{ id: 'g1', title: 'Pedir ajuda', measure: 'support', unit: null, baseline_value: '0', target_value: '4', start_value: '1', latest_value: '3', entries_in_period: 4 }] };
      }
      if (sql.includes('FROM medications')) {
        return { rows: [{ id: 'm2', name: 'Risperidona', dosage: '0.5mg', start_date: null, end_date: new Date() }] };
      }
      if (sql.includes('SELECT user_id FROM medical_appointments')) return { rows: [{ user_id: OWNER }] };
      return { rows: [] };
    }),
  };
  const consolidated = { getSummary: jest.fn().mockResolvedValue(consolidatedReport) };
  const service = new AppointmentPrepService(pool as never, appts, qs, consolidated as never);
  return { service, appts, qs, pool, consolidated };
}

describe('isSameProfessional', () => {
  it('compara pelo nome quando ambos têm nome, e pela especialidade caso contrário', () => {
    expect(isSameProfessional({ doctorName: 'Dra. Ana', specialty: 'x' }, { doctorName: ' dra. ana', specialty: 'y' })).toBe(true);
    expect(isSameProfessional({ doctorName: 'Dra. Ana', specialty: 'x' }, { doctorName: 'Dr. Bruno', specialty: 'x' })).toBe(false);
    expect(isSameProfessional({ doctorName: null, specialty: 'Fono' }, { doctorName: 'X', specialty: 'fono' })).toBe(true);
    expect(isSameProfessional({ doctorName: null, specialty: null }, { doctorName: null, specialty: null })).toBe(false);
  });
});

describe('AppointmentPrepService.getPrep', () => {
  it('responde 404 quando a consulta não é visível para quem pede (acesso decidido pela consulta)', async () => {
    const { service, qs, consolidated } = setup({ appt: null });
    await expect(service.getPrep(APPT, 'intruso')).rejects.toBeInstanceOf(NotFoundError);
    expect(qs.findAllByAppointment).not.toHaveBeenCalled();
    expect(consolidated.getSummary).not.toHaveBeenCalled();
  });

  it('usa a consulta anterior com o mesmo profissional como início do período', async () => {
    const { service, consolidated } = setup({ previous: [prevSummary] });
    const prep = await service.getPrep(APPT, OWNER);
    expect(prep.summary.period.basis).toBe('previous_appointment');
    expect(prep.summary.previousAppointment?.id).toBe(PREV);
    expect(prep.summary.previousAppointment?.summary).toBe('Iniciou melatonina');
    const days = consolidated.getSummary.mock.calls[0][2];
    expect(days).toBeGreaterThanOrEqual(45);
    expect(days).toBeLessThanOrEqual(46);
  });

  it('cai nos últimos 30 dias sem consulta anterior do mesmo profissional', async () => {
    const other = { ...prevSummary, doctorName: 'Dr. Bruno', specialty: 'Fono' };
    const { service, consolidated } = setup({ previous: [other] });
    const prep = await service.getPrep(APPT, OWNER);
    expect(prep.summary.period.basis).toBe('default_window');
    expect(prep.summary.previousAppointment).toBeNull();
    expect(consolidated.getSummary).toHaveBeenCalledWith(OWNER, CHILD, 30);
  });

  it('reaproveita o relatório consolidado e acrescenta metas e mudanças de medicação', async () => {
    const { service } = setup();
    const { summary } = await service.getPrep(APPT, OWNER);
    expect(summary.logs).toEqual({ totalCount: 15, byType: { sleep: 12, meltdown: 3 } });
    expect(summary.therapy?.sessionCount).toBe(6);
    expect(summary.goals?.[0]).toMatchObject({ measure: 'support', startValue: 1, latestValue: 3, entriesInPeriod: 4 });
    expect(summary.medications?.active[0].name).toBe('Melatonina');
    expect(summary.medications?.changes[0]).toMatchObject({ name: 'Risperidona', change: 'stopped' });
    expect(summary.notableEvents.map((e) => e.kind).sort()).toEqual(['appointment', 'assessment']);
  });
});

describe('perguntas', () => {
  it('grava a pergunta no dono da criança, com autoria de quem escreveu (care team)', async () => {
    const { service, qs } = setup({ questions: [question()] });
    await runWithScope({ actingUserId: 'terapeuta-1' }, () => service.addQuestion(APPT, { text: 'Nova' }, 'terapeuta-1'));
    expect(qs.save).toHaveBeenCalledWith(expect.objectContaining({
      userId: OWNER, authorUserId: 'terapeuta-1', childId: CHILD, appointmentId: APPT, text: 'Nova', position: 1,
    }));
  });

  it('o próprio dono não grava autoria', async () => {
    const { service, qs } = setup();
    await service.addQuestion(APPT, { text: 'Nova' }, OWNER);
    expect(qs.save.mock.calls[0][0].authorUserId).toBeUndefined();
  });

  it('recusa adicionar em consulta inacessível', async () => {
    const { service, qs } = setup({ appt: null });
    await expect(service.addQuestion(APPT, { text: 'x' }, 'intruso')).rejects.toBeInstanceOf(NotFoundError);
    expect(qs.save).not.toHaveBeenCalled();
  });

  it('limita o número de perguntas por consulta', async () => {
    const { service } = setup({ questions: Array.from({ length: 50 }, () => question()) });
    await expect(service.addQuestion(APPT, { text: 'x' }, OWNER)).rejects.toBeInstanceOf(ValidationError);
  });

  it('marcar como perguntada grava askedAt; desmarcar limpa', async () => {
    const { service, qs } = setup();
    await service.updateQuestion(APPT, Q1, { asked: true }, OWNER);
    expect(qs.update.mock.calls[0][2].askedAt).toBeInstanceOf(Date);
    await service.updateQuestion(APPT, Q1, { asked: false }, OWNER);
    expect(qs.update.mock.calls[1][2].askedAt).toBeNull();
  });

  it('não deixa editar/apagar pergunta de outra consulta pela URL desta', async () => {
    const { service, qs } = setup();
    qs.findById.mockResolvedValue(question({ appointmentId: PREV }));
    await expect(service.removeQuestion(APPT, Q1, OWNER)).rejects.toBeInstanceOf(NotFoundError);
    await expect(service.updateQuestion(APPT, Q1, { text: 'x' }, OWNER)).rejects.toBeInstanceOf(NotFoundError);
    expect(qs.delete).not.toHaveBeenCalled();
    expect(qs.update).not.toHaveBeenCalled();
  });
});

describe('getPrepForSharedProfessional', () => {
  it('respeita os blocos concedidos e esconde a autoria interna', async () => {
    const { service, appts } = setup({ questions: [question({ authorUserId: 'x' })] });
    const prep = await service.getPrepForSharedProfessional(CHILD, APPT, {
      logs: false, goals: false, therapy: false, medical: true, assessments: false,
    });
    expect(appts.findById).toHaveBeenCalledWith(APPT, OWNER);
    expect(prep.summary.logs).toBeNull();
    expect(prep.summary.goals).toBeNull();
    expect(prep.summary.therapy).toBeNull();
    expect(prep.summary.medications).not.toBeNull();
    expect(prep.summary.notableEvents.every((e) => e.kind !== 'assessment')).toBe(true);
    expect(prep.questions[0]).not.toHaveProperty('userId');
    expect(prep.questions[0]).not.toHaveProperty('authorUserId');
  });

  it('404 quando a consulta não é desta criança', async () => {
    const { service, pool } = setup();
    pool.query.mockResolvedValueOnce({ rows: [] });
    await expect(service.getPrepForSharedProfessional(CHILD, APPT, ALL_SECTIONS)).rejects.toBeInstanceOf(NotFoundError);
  });
});
