/**
 * Validadores de "Alívio para os pais": responsável do lembrete e negativas
 * do plano de saúde. A regra "o responsável é uma das pessoas da criança" não
 * mora aqui (é do service, contra o banco) — só a forma do dado.
 */
import { createReminderSchema, updateReminderSchema, remindersPeopleQuerySchema } from '../reminderValidation';
import {
  createInsuranceDenialSchema,
  updateInsuranceDenialSchema,
  listInsuranceDenialFiltersSchema,
} from '../insuranceDenialValidation';

const CHILD = '018f4e8a-1111-7000-8000-000000000001';
const base = { childId: CHILD, title: 'Ligar para a escola', dueAt: '2026-12-20T10:00:00.000Z' };

describe('reminder assignee', () => {
  test('aceita responsável com nome; ambos opcionais', () => {
    expect(createReminderSchema.safeParse({ ...base, assigneeUserId: 'user-2', assigneeName: 'Vó Lúcia' }).success).toBe(true);
    expect(createReminderSchema.safeParse(base).success).toBe(true);
  });

  test('null é aceito nos dois campos (tirar o responsável)', () => {
    expect(updateReminderSchema.safeParse({ assigneeUserId: null, assigneeName: null }).success).toBe(true);
  });

  test('nome com mais de 80 caracteres é recusado', () => {
    const result = createReminderSchema.safeParse({ ...base, assigneeName: 'a'.repeat(81) });
    expect(result.success).toBe(false);
  });

  test('responsável vazio é recusado', () => {
    expect(createReminderSchema.safeParse({ ...base, assigneeUserId: '   ' }).success).toBe(false);
  });

  test('people exige childId de UUID', () => {
    expect(remindersPeopleQuerySchema.safeParse({ childId: CHILD }).success).toBe(true);
    expect(remindersPeopleQuerySchema.safeParse({ childId: 'nao-e-uuid' }).success).toBe(false);
  });
});

describe('insurance denial', () => {
  const create = { childId: CHILD, deniedOn: '2026-03-02', item: 'Fonoaudiologia' };

  test('cria com o mínimo (criança, data, o que foi negado)', () => {
    expect(createInsuranceDenialSchema.safeParse(create).success).toBe(true);
  });

  test('status fora de open/appealed/resolved é recusado; o padrão fica por conta do banco', () => {
    expect(createInsuranceDenialSchema.safeParse({ ...create, status: 'appealed' }).success).toBe(true);
    expect(createInsuranceDenialSchema.safeParse({ ...create, status: 'rejeitada' }).success).toBe(false);
  });

  test('data que não é YYYY-MM-DD é recusada', () => {
    expect(createInsuranceDenialSchema.safeParse({ ...create, deniedOn: '02/03/2026' }).success).toBe(false);
  });

  test('o que foi negado é obrigatório e tem limite de 200 caracteres', () => {
    expect(createInsuranceDenialSchema.safeParse({ ...create, item: '' }).success).toBe(false);
    expect(createInsuranceDenialSchema.safeParse({ ...create, item: 'x'.repeat(201) }).success).toBe(false);
  });

  test('a atualização não aceita trocar a criança', () => {
    const parsed = updateInsuranceDenialSchema.parse({ childId: CHILD, status: 'resolved' });
    expect(parsed).toEqual({ status: 'resolved' });
  });

  test('a listagem exige childId', () => {
    expect(listInsuranceDenialFiltersSchema.safeParse({}).success).toBe(false);
    expect(listInsuranceDenialFiltersSchema.safeParse({ childId: CHILD }).success).toBe(true);
  });
});
