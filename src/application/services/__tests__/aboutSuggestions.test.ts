import { buildAboutSuggestions } from '../aboutSuggestions';

const base = { learnings: [], sensoryTriggers: null, calmingStrategies: null };

describe('buildAboutSuggestions', () => {
  test('sem dados: nenhuma sugestão', () => {
    expect(buildAboutSuggestions(base)).toEqual([]);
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
