import { buildAboutSuggestions, SENSORY_HIGH_AVERAGE } from '../aboutSuggestions';

const base = { sensory: null, learnings: [], sensoryTriggers: null, calmingStrategies: null };

describe('buildAboutSuggestions', () => {
  test('sem dados: nenhuma sugestão', () => {
    expect(buildAboutSuggestions(base)).toEqual([]);
  });

  test('sensibilidade auditiva alta vira "barulho me incomoda"; média não vira nada', () => {
    const out = buildAboutSuggestions({
      ...base,
      sensory: {
        auditory_processing_raw_score: 8 * SENSORY_HIGH_AVERAGE, // no limiar
        visual_processing_raw_score: 6 * 2, // ocasionalmente
        tactile_processing_raw_score: null,
      },
    });
    expect(out).toEqual([
      { section: 'bothers', source: 'sensory_profile', key: 'about.suggest.sensory.auditory' },
    ]);
  });

  test('aprendizados que funcionaram caem na seção certa', () => {
    const out = buildAboutSuggestions({
      ...base,
      learnings: [
        { title: 'Avisar antes de trocar de atividade', category: 'school' },
        { title: 'Mostrar figuras para pedir', category: 'communication' },
        { title: 'Fone abafador no recreio', category: 'sensory' },
        { title: 'Outra coisa', category: 'other' },
      ],
    });
    expect(out.map((s) => [s.section, s.text])).toEqual([
      ['helps', 'Avisar antes de trocar de atividade'],
      ['communication', 'Mostrar figuras para pedir'],
      ['calms', 'Fone abafador no recreio'],
      ['helps', 'Outra coisa'],
    ]);
  });

  test('notas de cuidado viram itens, uma por linha, sem repetir', () => {
    const out = buildAboutSuggestions({
      ...base,
      sensoryTriggers: 'Barulho alto\n- Etiqueta na roupa; barulho alto',
      calmingStrategies: 'Abraço apertado',
    });
    expect(out).toEqual([
      { section: 'bothers', source: 'care_notes', text: 'Barulho alto' },
      { section: 'bothers', source: 'care_notes', text: 'Etiqueta na roupa' },
      { section: 'calms', source: 'care_notes', text: 'Abraço apertado' },
    ]);
  });
});
