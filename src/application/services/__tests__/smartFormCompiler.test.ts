import { SmartFormField, SmartFormFieldWidget, SmartFormSchema } from '../../../domain/entities/SmartFormTemplate';
import {
  COMPILER_SYSTEM_PROMPT,
  applyCompileChunk,
  assignScaleGroups,
  buildCompileUserMessage,
  isWidgetCompatible,
  mapInstrumentResponse,
  sanitizeWidgetUnit,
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

describe('widget choice', () => {
  // One field per type/option shape, so each sanitize rule has a concrete case.
  const widgetSchema = (): SmartFormSchema => ({
    sections: [
      {
        id: 'sec_w',
        title: 'Rotina',
        fields: [
          { id: 'texto', label: 'Texto curto', type: 'text' },
          { id: 'longo', label: 'Conte mais', type: 'textarea' },
          { id: 'bool', label: 'Aceita?', type: 'boolean' },
          { id: 'data', label: 'Data', type: 'date' },
          { id: 'sim_nao', label: 'Dorme bem?', type: 'single_choice', options: [{ value: 's', label: 'Sim' }, { value: 'n', label: 'Não' }] },
          { id: 'tres', label: 'Escolha', type: 'single_choice', options: ['a', 'b', 'c'].map((v) => ({ value: v, label: v })) },
          { id: 'multi', label: 'Marque', type: 'multi_choice', options: ['a', 'b'].map((v) => ({ value: v, label: v })) },
          { id: 'assinatura', label: 'Assinatura', type: 'signature' },
          { id: 'escala', label: 'Intensidade', type: 'scale' },
          { id: 'grupo_a', label: 'Item A', type: 'single_choice', options: ['x', 'y', 'z'].map((v) => ({ value: v, label: v })), scaleGroupId: 'sg_1' },
          { id: 'grupo_b', label: 'Item B', type: 'single_choice', options: ['x', 'y', 'z'].map((v) => ({ value: v, label: v })), scaleGroupId: 'sg_1' },
          { id: 'grupo_c', label: 'Item C', type: 'single_choice', options: ['x', 'y', 'z'].map((v) => ({ value: v, label: v })), scaleGroupId: 'sg_1' },
        ],
      },
    ],
    scaleGroups: [{ id: 'sg_1', options: [{ value: 'x', plainLabel: 'X' }] }],
  });

  const applyWidgets = (fields: Array<Record<string, unknown>>) => {
    const s = startCompile(widgetSchema());
    return applyCompileChunk(s, { fields }, 50).sections[0].fields;
  };
  const byId = (fields: SmartFormField[], id: string) => fields.find((f) => f.id === id)!;

  it('the prompt asks for the widget catalog and the JSON shape', () => {
    for (const w of ['chips', 'tide', 'time', 'number', 'yesno', 'date', 'longtext']) {
      expect(COMPILER_SYSTEM_PROMPT).toContain(`"${w}"`);
    }
    expect(COMPILER_SYSTEM_PROMPT).toContain('"widgetUnit"');
  });

  it('the user message tells the model which fields belong to a scale', () => {
    const msg = buildCompileUserMessage(assignScaleGroups(widgetSchema()), 0, 50);
    expect(msg).toContain('"id":"grupo_a","section":"Rotina","printed":"Item A","type":"single_choice","options":["x","y","z"],"scale":true');
    expect(msg).toContain('"id":"texto","section":"Rotina","printed":"Texto curto","type":"text","scale":false');
  });

  it('keeps a valid widget on fields of the matching type, with a trimmed unit only for number', () => {
    expect(byId(applyWidgets([{ id: 'texto', widget: 'time', widgetUnit: 'horas' }]), 'texto')).toMatchObject({ widget: 'time', widgetUnit: null });
    expect(byId(applyWidgets([{ id: 'texto', widget: 'number', widgetUnit: ' horas ' }]), 'texto')).toMatchObject({ widget: 'number', widgetUnit: 'horas' });
    expect(byId(applyWidgets([{ id: 'sim_nao', widget: 'yesno' }]), 'sim_nao')).toMatchObject({ widget: 'yesno', widgetUnit: null });
    expect(byId(applyWidgets([{ id: 'data', widget: 'date' }]), 'data')).toMatchObject({ widget: 'date' });
    expect(byId(applyWidgets([{ id: 'longo', widget: 'longtext' }]), 'longo')).toMatchObject({ widget: 'longtext' });
    expect(byId(applyWidgets([{ id: 'tres', widget: 'chips' }]), 'tres')).toMatchObject({ widget: 'chips' });
    expect(byId(applyWidgets([{ id: 'grupo_a', widget: 'tide' }]), 'grupo_a')).toMatchObject({ widget: 'tide' });
  });

  it('drops a widgetUnit longer than 20 characters even for number', () => {
    expect(byId(applyWidgets([{ id: 'texto', widget: 'number', widgetUnit: 'x'.repeat(21) }]), 'texto')).toMatchObject({ widget: 'number', widgetUnit: null });
  });

  it('drops a widget that does not fit the field type', () => {
    const fields = applyWidgets([
      { id: 'bool', widget: 'number', widgetUnit: 'vezes' },
      { id: 'texto', widget: 'yesno' },
      { id: 'data', widget: 'chips' },
      { id: 'longo', widget: 'date' },
      { id: 'escala', widget: 'chips' },
      { id: 'assinatura', widget: 'longtext' },
    ]);
    expect(byId(fields, 'bool').widget).toBeNull();
    expect(byId(fields, 'texto').widget).toBeNull();
    expect(byId(fields, 'data').widget).toBeNull();
    expect(byId(fields, 'longo').widget).toBeNull();
    expect(byId(fields, 'escala').widget).toBeNull();
    expect(byId(fields, 'assinatura').widget).toBeNull();
  });

  it('applies the per-type compatibility rules', () => {
    const single2 = { type: 'single_choice' as const, options: [{ value: 'a', label: 'a' }, { value: 'b', label: 'b' }] };
    const single3 = { type: 'single_choice' as const, options: ['a', 'b', 'c'].map((v) => ({ value: v, label: v })) };
    const grouped = { ...single3, scaleGroupId: 'sg_1' };
    const cases: Array<[SmartFormFieldWidget, Partial<SmartFormField>, boolean]> = [
      ['time', { type: 'text' }, true],
      ['time', { type: 'date' }, false],
      ['number', { type: 'text' }, true],
      ['number', single2, false],
      ['yesno', { type: 'boolean' }, true],
      ['yesno', single2, true],
      ['yesno', single3, false],
      ['yesno', { type: 'multi_choice', options: single2.options }, false],
      ['tide', { type: 'scale' }, true],
      ['tide', grouped, true],
      ['tide', single3, false],
      ['date', { type: 'date' }, true],
      ['date', { type: 'text' }, true],
      ['date', { type: 'textarea' }, false],
      ['longtext', { type: 'text' }, true],
      ['longtext', { type: 'textarea' }, true],
      ['longtext', { type: 'boolean' }, false],
      ['chips', single3, true],
      ['chips', { type: 'multi_choice', options: single2.options }, true],
      ['chips', { type: 'text' }, false],
    ];
    for (const [widget, field, expected] of cases) {
      expect({ widget, field: field.type, ok: isWidgetCompatible(widget, { options: undefined, scaleGroupId: null, ...field } as SmartFormField) }).toEqual({
        widget,
        field: field.type,
        ok: expected,
      });
    }
  });

  it('sanitizes widgetUnit: number only, trimmed, at most 20 characters', () => {
    expect(sanitizeWidgetUnit('number', '  vezes  ')).toBe('vezes');
    expect(sanitizeWidgetUnit('number', '   ')).toBeNull();
    expect(sanitizeWidgetUnit('number', 'a'.repeat(20))).toBe('a'.repeat(20));
    expect(sanitizeWidgetUnit('number', 'a'.repeat(21))).toBeNull();
    expect(sanitizeWidgetUnit('time', 'horas')).toBeNull();
    expect(sanitizeWidgetUnit(null, 'horas')).toBeNull();
    expect(sanitizeWidgetUnit('number', 42 as unknown as string)).toBeNull();
  });

  it('turns unknown widget names into null without discarding the field plain text', () => {
    const fields = applyWidgets([{ id: 'texto', plainQuestion: 'Qual o nome?', widget: 'carrossel', widgetUnit: 'x' }]);
    expect(byId(fields, 'texto')).toMatchObject({ plainQuestion: 'Qual o nome?', widget: null, widgetUnit: null });
  });

  it('never changes type, label, options or ids', () => {
    const before = widgetSchema().sections[0].fields;
    const after = applyWidgets([
      { id: 'tres', widget: 'chips', type: 'text', label: 'Outro', options: [] },
      { id: 'sim_nao', widget: 'yesno' },
    ]);
    for (const f of before) {
      const next = byId(after, f.id);
      expect({ id: next.id, type: next.type, label: next.label, options: next.options }).toEqual({
        id: f.id,
        type: f.type,
        label: f.label,
        options: f.options,
      });
    }
    expect(byId(after, 'tres').widget).toBe('chips');
    expect(byId(after, 'sim_nao').widget).toBe('yesno');
  });

  it('keeps the compile version so existing templates are not recompiled', () => {
    const s = startCompile(widgetSchema());
    expect(s.compile?.version).toBe(2);
  });
});
