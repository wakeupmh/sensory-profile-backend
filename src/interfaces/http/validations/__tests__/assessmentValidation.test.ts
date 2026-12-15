/**
 * Zod validation tests for createAssessmentSchema.
 *
 * Covers:
 *  1. Removed licensed instruments (Perfil Sensorial 2, M-CHAT-R) are rejected on create
 *  2. instrumentId is required on create
 *  3. ATEC numeric values accepted
 *  4. ATEC subscale allowedValues enforcement
 *  5. ATEC rejects string values from the removed scales
 *  6. Section comments open (section keys are not checked at the Zod layer)
 *  7. parentAssessmentId (M-CHAT follow-up link) is no longer accepted
 *
 * All tests work directly against the exported Zod schema — no running server needed.
 */

// Register all instruments so getInstrument() returns the right objects
import 'instruments/atec';

import { createAssessmentSchema } from '../assessmentValidation';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const VALID_CHILD = {
  name: 'Maria Silva',
  birthDate: '2015-06-15',
};

/** Build a responses array of `count` items starting at `startId`, all with the given value. */
function makeResponses(
  count: number,
  value: string,
  startId = 1,
): Array<{ itemId: number; response: string }> {
  return Array.from({ length: count }, (_, i) => ({
    itemId: startId + i,
    response: value,
  }));
}

/** Parse the schema and return { success, error }. */
function parse(payload: unknown) {
  return createAssessmentSchema.safeParse(payload);
}

const issueMessages = (result: ReturnType<typeof parse>): string =>
  result.success ? '' : result.error.issues.map((i) => i.message).join(' ');

// ---------------------------------------------------------------------------
// 1. Removed instruments are rejected
// ---------------------------------------------------------------------------

describe('removed licensed instruments are rejected on create', () => {
  const REMOVED_IDS = ['crianca-3-14', 'crianca-pequena', 'mchat-r', 'mchat-rf-followup'];

  test.each(REMOVED_IDS)('instrumentId "%s" fails with a clear message', (instrumentId) => {
    const result = parse({
      instrumentId,
      child: VALID_CHILD,
      responses: makeResponses(1, '1', 2001),
    });
    expect(result.success).toBe(false);
    expect(issueMessages(result)).toMatch(new RegExp(`Instrumento "${instrumentId}" não é suportado`));
    expect(issueMessages(result)).toMatch(/atec/);
  });

  test.each(['toString', '__proto__', 'constructor'])('prototype name "%s" is not an instrument', (instrumentId) => {
    const result = parse({ instrumentId, child: VALID_CHILD, responses: makeResponses(1, '1', 2001) });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 2. instrumentId is required on create
// ---------------------------------------------------------------------------

describe('instrumentId is required on create', () => {
  test('omitting instrumentId fails (it no longer defaults to a removed instrument)', () => {
    const result = parse({
      child: VALID_CHILD,
      responses: makeResponses(1, '1', 2001),
    });
    expect(result.success).toBe(false);
    expect(issueMessages(result)).toMatch(/instrumentId/);
  });
});

// ---------------------------------------------------------------------------
// 3. ATEC values accepted
// ---------------------------------------------------------------------------

describe('ATEC — numeric string values accepted', () => {
  const ATEC_VALUES = ['0', '1', '2', '3'];

  test.each(ATEC_VALUES)('response "%s" passes for ATEC instrument', (value) => {
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses: makeResponses(1, value, 2001),
    });
    expect(result.success).toBe(true);
  });

  test('mixed 0-3 responses all pass for ATEC', () => {
    const responses = [
      { itemId: 2001, response: '0' },
      { itemId: 2002, response: '1' },
      { itemId: 2003, response: '2' },
      { itemId: 2004, response: '3' },
    ];
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses,
    });
    expect(result.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4. ATEC subscale allowedValues enforcement
// ---------------------------------------------------------------------------

describe('ATEC — subscale allowedValues enforcement', () => {
  test('Sociability item (2015) with value "3" is rejected (subscale allows only 0-2)', () => {
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses: [{ itemId: 2015, response: '3' }],
    });
    expect(result.success).toBe(false);
    expect(issueMessages(result)).toMatch(/sociabilidade/i);
    expect(issueMessages(result)).toMatch(/Invalid response value/i);
  });

  test('Sensory/Cognitive Awareness item (2035) with value "3" is rejected', () => {
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses: [{ itemId: 2035, response: '3' }],
    });
    expect(result.success).toBe(false);
  });

  test('Sociability item with value "2" still passes', () => {
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses: [{ itemId: 2015, response: '2' }],
    });
    expect(result.success).toBe(true);
  });

  test('Speech item (2001) with value "3" still passes (no allowedValues restriction)', () => {
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses: [{ itemId: 2001, response: '3' }],
    });
    expect(result.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 5. ATEC rejects the removed scales' string values
// ---------------------------------------------------------------------------

describe('ATEC — rejects removed-scale string values', () => {
  const REMOVED_SCALE_STRINGS = [
    'quase sempre',
    'frequentemente',
    'metade do tempo',
    'ocasionalmente',
    'quase nunca',
    'não se aplica',
    'sim',
    'nao',
    'passou',
    'falhou',
  ];

  test.each(REMOVED_SCALE_STRINGS)('value "%s" is rejected on ATEC instrument', (value) => {
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses: makeResponses(1, value, 2001),
    });
    expect(result.success).toBe(false);
    expect(issueMessages(result)).toMatch(/Invalid response value/i);
  });
});

// ---------------------------------------------------------------------------
// 6. Section comments — open section keys
// ---------------------------------------------------------------------------

describe('sectionComments — open section key accepted', () => {
  test('ATEC section key "fala" is accepted', () => {
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses: makeResponses(1, '1', 2001),
      sectionComments: [{ section: 'fala', comments: 'Some comment here.' }],
    });
    expect(result.success).toBe(true);
  });

  test('arbitrary section key is accepted (Zod layer is open)', () => {
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses: makeResponses(1, '1', 2001),
      sectionComments: [{ section: 'triagem', comments: 'Comment.' }],
    });
    expect(result.success).toBe(true);
  });

  test('empty section key is rejected', () => {
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses: makeResponses(1, '1', 2001),
      sectionComments: [{ section: '', comments: 'Comment.' }],
    });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 7. parentAssessmentId (M-CHAT follow-up link) is no longer accepted
// ---------------------------------------------------------------------------

describe('parentAssessmentId is not accepted on create', () => {
  test('a valid UUID is rejected as an unknown key', () => {
    const result = parse({
      instrumentId: 'atec',
      child: VALID_CHILD,
      responses: makeResponses(1, '1', 2001),
      parentAssessmentId: '018f4e8a-1234-7abc-8def-0123456789ab',
    });
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// O que o formulário de avaliação realmente envia
// ---------------------------------------------------------------------------

describe('payload do formulário de avaliação', () => {
  const base = {
    instrumentId: 'atec',
    child: { id: '018f4e8a-0000-7000-8000-000000000001', name: 'Léo Souza', birthDate: '2022-02-03', gender: 'male', nationalIdentity: '', otherInfo: '' },
    examiner: { name: 'Dra. Júlia Lima', profession: 'Terapeuta ocupacional', contact: '' },
    caregiver: { name: "Maria D'Ávila", relationship: 'mother', contact: '' },
    responses: makeResponses(77, '1', 2001),
  };

  test.each(['mother', 'father', 'grandparent', 'sibling', 'other'])('aceita parentesco %s', (relationship) => {
    expect(createAssessmentSchema.safeParse({ ...base, caregiver: { ...base.caregiver, relationship } }).success).toBe(true);
  });

  test('campos opcionais em branco viram "não informado"', () => {
    const parsed = createAssessmentSchema.parse(base);
    expect(parsed.child.nationalIdentity).toBeUndefined();
    expect(parsed.examiner?.contact).toBeUndefined();
  });

  test('mantém o id da criança escolhida', () => {
    expect(createAssessmentSchema.parse(base).child.id).toBe(base.child.id);
  });

  test.each(['Dra. Júlia Lima', 'José da S. Lima', 'Łucja Nowak'])('aceita o nome %s', (name) => {
    expect(createAssessmentSchema.safeParse({ ...base, examiner: { ...base.examiner, name } }).success).toBe(true);
  });

  test('nome com dígito é recusado, com mensagem em português', () => {
    const r = createAssessmentSchema.safeParse({ ...base, child: { ...base.child, name: 'Léo 2' } });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r)).toContain('Nome da criança só pode ter letras');
  });
});
