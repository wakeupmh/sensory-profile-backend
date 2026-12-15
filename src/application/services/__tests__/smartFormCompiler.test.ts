import { SmartFormField, SmartFormSchema } from '../../../domain/entities/SmartFormTemplate';
import {
  applyCompileChunk,
  assignScaleGroups,
  buildCompileUserMessage,
  mapInstrumentResponse,
  startCompile,
} from '../smartFormCompiler';

const freq = ['Quase sempre', 'Frequentemente', 'Metade do tempo', 'Ocasionalmente', 'Quase nunca'].map(
  (label, i) => ({ value: `o${i}`, label }),
);

const item = (id: string, label: string): SmartFormField => ({
  id,
  label,
  originalLabel: label,
  type: 'single_choice',
  options: freq,
});

function makeSchema(): SmartFormSchema {
  return {
    formTitle: 'Questionário do cuidador',
    sections: [
      {
        id: 'sec_dados',
        title: 'Dados',
        fields: [
          { id: 'nome', label: 'Primeiro nome da criança', type: 'text' },
          { id: 'data_teste', label: 'Data do teste', type: 'date' },
          { id: 'examinador', label: 'Nome do examinador', type: 'text' },
          {
            id: 'sexo',
            label: 'Sexo',
            type: 'single_choice',
            options: [
              { value: 'm', label: 'Masculino' },
              { value: 'f', label: 'Feminino' },
            ],
          },
        ],
      },
      {
        id: 'sec_aud',
        title: 'Processamento auditivo',
        fields: [item('a1', 'Item 1'), item('a2', 'Item 2'), item('a3', 'Item 3')],
      },
    ],
  };
}

describe('assignScaleGroups', () => {
  it('groups ≥3 choice fields sharing identical options and leaves others alone', () => {
    const out = assignScaleGroups(makeSchema());
    expect(out.scaleGroups).toHaveLength(1);
    const [group] = out.scaleGroups!;
    expect(group.options.map((o) => o.value)).toEqual(['o0', 'o1', 'o2', 'o3', 'o4']);
    const aud = out.sections[1].fields;
    expect(aud.every((f) => f.scaleGroupId === group.id)).toBe(true);
    expect(out.sections[0].fields.find((f) => f.id === 'sexo')?.scaleGroupId).toBeNull();
  });
});

describe('startCompile + applyCompileChunk', () => {
  it('starts pending with total = number of fields', () => {
    const s = startCompile(makeSchema());
    expect(s.compile).toEqual({ status: 'pending', cursor: 0, total: 7, version: 2 });
  });

  it('only sends scale groups on the first chunk', () => {
    const s = startCompile(makeSchema());
    expect(buildCompileUserMessage(s, 0, 4)).toContain('sg_1');
    expect(buildCompileUserMessage(s, 4, 4)).not.toContain('sg_1');
  });

  it('applies plain language defensively and advances the cursor', () => {
    const s = startCompile(makeSchema());
    const next = applyCompileChunk(
      s,
      {
        knownInstrument: null,
        fields: [
          { id: 'nome', plainQuestion: 'Qual é o primeiro nome de {crianca}?', example: null, audience: 'caregiver' },
          { id: 'data_teste', plainQuestion: 'Data de hoje', audience: 'caregiver', autoValue: 'today' },
          { id: 'examinador', plainQuestion: 'Nome do profissional', audience: 'professional' },
          { id: 'sexo', plainQuestion: 123 }, // invalid → ignored
          { id: 'ghost', plainQuestion: 'not in form' }, // unknown id → ignored
        ],
        scaleGroups: [
          {
            id: 'sg_1',
            intro: 'Pense no último mês.',
            options: [
              { value: 'o0', plainLabel: 'Quase todo dia', hint: '9 de cada 10 vezes', level: 5 },
              { value: 'o1', plainLabel: 'Muitas vezes', level: 9 }, // out of range → this option ignored, siblings kept
            ],
          },
        ],
      },
      4,
    );

    const fields = next.sections.flatMap((x) => x.fields);
    expect(fields.find((f) => f.id === 'nome')?.plainQuestion).toBe('Qual é o primeiro nome de {crianca}?');
    expect(fields.find((f) => f.id === 'data_teste')?.autoValue).toBe('today');
    expect(fields.find((f) => f.id === 'examinador')?.audience).toBe('professional');
    expect(fields.find((f) => f.id === 'sexo')?.plainQuestion).toBeUndefined();
    expect(next.scaleGroups![0].intro).toBe('Pense no último mês.');
    expect(next.scaleGroups![0].options[0]).toMatchObject({ plainLabel: 'Quase todo dia', hint: '9 de cada 10 vezes', level: 5 });
    expect(next.scaleGroups![0].options[1].plainLabel).toBe('Frequentemente');
    expect(next.compile).toMatchObject({ cursor: 4, status: 'pending' });

    const done = applyCompileChunk(next, 'garbage', 4);
    expect(done.compile).toMatchObject({ cursor: 7, status: 'done' });
  });

  it('drops instrument refs beyond the instrument item count', () => {
    const s = startCompile(makeSchema());
    const next = applyCompileChunk(s, {
      knownInstrument: 'atec',
      fields: [
        { id: 'a1', plainQuestion: 'x', instrumentRef: { instrumentId: 'atec', itemNumber: 3 } },
        { id: 'a2', plainQuestion: 'y', instrumentRef: { instrumentId: 'atec', itemNumber: 99 } },
      ],
    });
    const fields = next.sections.flatMap((x) => x.fields);
    expect(next.knownInstrument).toBe('atec');
    expect(fields.find((f) => f.id === 'a1')?.instrumentRef).toEqual({ instrumentId: 'atec', itemNumber: 3 });
    expect(fields.find((f) => f.id === 'a2')?.instrumentRef).toBeNull();
  });

  it('ignores instrument ids that were removed from Vela', () => {
    const s = startCompile(makeSchema());
    const next = applyCompileChunk(s, {
      knownInstrument: 'mchat-r',
      fields: [{ id: 'a1', plainQuestion: 'x', instrumentRef: { instrumentId: 'mchat-r', itemNumber: 3 } }],
    });
    expect(next.knownInstrument).toBeNull();
    expect(next.sections.flatMap((x) => x.fields).find((f) => f.id === 'a1')?.instrumentRef).toBeUndefined();
  });

  it('reads a template stored with a removed knownInstrument as having none', () => {
    const s = { ...startCompile(makeSchema()), knownInstrument: 'mchat-r' } as unknown as SmartFormSchema;
    const next = applyCompileChunk(s, { fields: [], sections: [] });
    expect(next.knownInstrument).toBeNull();
  });
});

describe('section guide lines', () => {
  it('asks for them once, with a sample of each block', () => {
    const s = startCompile(makeSchema());
    const first = buildCompileUserMessage(s, 0, 4);
    expect(first).toContain('sections a acompanhar');
    expect(first).toContain('Processamento auditivo');
    expect(buildCompileUserMessage(s, 4, 4)).toContain('responda "sections": []');
  });

  it('stores valid lines per section and ignores unknown ids or bad values', () => {
    const s = startCompile(makeSchema());
    const next = applyCompileChunk(
      s,
      {
        fields: [],
        sections: [
          { id: 'sec_aud', intro: 'Agora algumas perguntas sobre sons.', reactionHigh: 'Pelo que você contou, sons aparecem muito para {crianca}.', reactionLow: 42 },
          { id: 'sec_dados', intro: null, reactionHigh: null, reactionLow: null },
          { id: 'nao_existe', intro: 'x' },
        ],
      },
      4,
    );
    const aud = next.sections.find((sec) => sec.id === 'sec_aud')!;
    expect(aud.guide).toEqual({
      intro: 'Agora algumas perguntas sobre sons.',
      reactionHigh: 'Pelo que você contou, sons aparecem muito para {crianca}.',
      reactionLow: null,
    });
    expect(next.sections.find((sec) => sec.id === 'sec_dados')!.guide).toBeNull();
  });
});

describe('mapInstrumentResponse', () => {
  it('maps ATEC numeric responses by option order', () => {
    const f = item('x', 'x');
    expect(mapInstrumentResponse(f, 'atec', '2')).toBe('o2');
    expect(mapInstrumentResponse(f, 'atec', '9')).toBeNull();
  });
});
