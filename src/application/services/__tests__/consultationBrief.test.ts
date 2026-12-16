import { parseConsultationBrief } from '../AISummaryService';

describe('parseConsultationBrief', () => {
  it('reads the three sections the brief screen shows', () => {
    const raw = '```json\n' + JSON.stringify({
      whatChanged: '- Dorme melhor',
      currentTreatments: '- Fonoaudiologia semanal',
      suggestedQuestions: ['Vale repetir a avaliação?'],
    }) + '\n```';
    expect(parseConsultationBrief(raw)).toEqual({
      whatChanged: '- Dorme melhor',
      currentTreatments: '- Fonoaudiologia semanal',
      suggestedQuestions: ['Vale repetir a avaliação?'],
    });
  });

  it('keeps a field that is fine when another is malformed', () => {
    const raw = JSON.stringify({ whatChanged: '- Algo', currentTreatments: 3, suggestedQuestions: 'uma' });
    expect(parseConsultationBrief(raw)).toEqual({ whatChanged: '- Algo', currentTreatments: '', suggestedQuestions: [] });
  });

  it('keeps prose as "what changed" instead of losing it', () => {
    expect(parseConsultationBrief('Sem JSON aqui.').whatChanged).toBe('Sem JSON aqui.');
  });
});
