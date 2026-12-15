import {
  buildConversationUserMessage,
  validateConversationTurnOutput,
} from '../smartFormConversation';
import type { SmartFormSchema } from '../../../domain/entities/SmartFormTemplate';

const sampleSchema: SmartFormSchema = {
  version: 1,
  sections: [
    {
      id: 'sec_sleep',
      title: 'Sono e rotina',
      fields: [
        {
          id: 'f_bedtime',
          label: 'Horário de dormir',
          plainQuestion: 'Que horas costuma dormir?',
          type: 'text',
          widget: 'time',
          required: false,
        },
        {
          id: 'f_wakings',
          label: 'Despertares noturnos',
          type: 'scale',
          required: false,
        },
        {
          id: 'f_sound',
          label: 'Sensibilidade a sons',
          type: 'single_choice',
          required: false,
          options: [
            { value: 'always', label: 'Quase sempre' },
            { value: 'sometimes', label: 'Às vezes' },
            { value: 'never', label: 'Nunca' },
          ],
        },
        {
          id: 'f_meds',
          label: 'Usa medicação contínua?',
          type: 'boolean',
          required: false,
        },
      ],
    },
  ],
};

describe('smartFormConversation', () => {
  it('builds extract prompt with unanswered fields and prioritizes currentFieldId', () => {
    const msg = buildConversationUserMessage(
      sampleSchema,
      { f_bedtime: '21:00' },
      {
        mode: 'extract',
        message: 'Acorda 2 vezes e tapa os ouvidos com barulho',
        currentFieldId: 'f_sound',
        childName: 'Lucas',
        locale: 'pt-BR',
      },
    );
    const payload = JSON.parse(msg);
    expect(payload.mode).toBe('extract');
    expect(payload.childName).toBe('Lucas');
    expect(payload.fields.map((f: { id: string }) => f.id)).toEqual(['f_sound', 'f_wakings', 'f_meds']);
  });

  it('builds explain prompt targeting the requested field', () => {
    const msg = buildConversationUserMessage(
      sampleSchema,
      {},
      { mode: 'explain', currentFieldId: 'f_sound', childName: 'Lucas', locale: 'en-US' },
    );
    const payload = JSON.parse(msg);
    expect(payload.mode).toBe('explain');
    expect(payload.locale).toBe('en-US');
    expect(payload.field.id).toBe('f_sound');
  });

  it('validates extracted values against schema and drops invalid options or unknown fields', () => {
    const result = validateConversationTurnOutput(
      {
        empathyReply: 'Entendi, acordar duas vezes puxa bastante.',
        extracted: [
          { fieldId: 'f_bedtime', value: '21:00', displayLabel: 'Dorme às 21h' },
          { fieldId: 'f_wakings', value: '2', displayLabel: '2 vezes por noite' },
          { fieldId: 'f_sound', value: 'ALWAYS', displayLabel: 'Quase sempre' },
          { fieldId: 'f_meds', value: 'sim' },
          { fieldId: 'f_unknown', value: 'hack' },
          { fieldId: 'f_sound', value: 'never' }, // duplicate
        ],
        clarification: null,
        suggestedReplies: [],
      },
      sampleSchema,
      'pt-BR',
    );

    expect(result.empathyReply).toBe('Entendi, acordar duas vezes puxa bastante.');
    expect(result.extracted).toEqual([
      { fieldId: 'f_bedtime', fieldLabel: 'Que horas costuma dormir?', value: '21:00', displayLabel: 'Dorme às 21h' },
      { fieldId: 'f_wakings', fieldLabel: 'Despertares noturnos', value: 2, displayLabel: '2 vezes por noite' },
      { fieldId: 'f_sound', fieldLabel: 'Sensibilidade a sons', value: 'always', displayLabel: 'Quase sempre' },
      { fieldId: 'f_meds', fieldLabel: 'Usa medicação contínua?', value: true, displayLabel: 'Sim' },
    ]);
  });

  it('rejects invalid single_choice values cleanly', () => {
    const result = validateConversationTurnOutput(
      {
        empathyReply: 'Ok',
        extracted: [{ fieldId: 'f_sound', value: 'invented_option' }],
      },
      sampleSchema,
      'pt-BR',
    );
    expect(result.extracted).toEqual([]);
  });
});
