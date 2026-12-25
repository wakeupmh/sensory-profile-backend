import { SmartFormField, SmartFormFieldWidget, SmartFormSchema } from '../../../domain/entities/SmartFormTemplate';
import {
  COMPILER_SYSTEM_PROMPT,
  applyCompileChunk,
  assignScaleGroups,
  buildCompileUserMessage,
  isNumberWidgetBlocked,
  isWidgetCompatible,
  mapInstrumentResponse,
  echoPointsToNeighbor,
  normalizeChildToken,
  passesSemanticGuard,
  refineAudience,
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
  it('groups ≥3 choice fields sharing identical options (with >=3 substantive levels) and never groups binary Sim/Não', () => {
    const out = assignScaleGroups(makeSchema());
    expect(out.scaleGroups).toHaveLength(1);
    const [group] = out.scaleGroups!;
    expect(group.options.map((o) => o.value)).toEqual(['o0', 'o1', 'o2', 'o3', 'o4']);
    const aud = out.sections[1].fields;
    expect(aud.every((f) => f.scaleGroupId === group.id)).toBe(true);
    expect(out.sections[0].fields.find((f) => f.id === 'sexo')?.scaleGroupId).toBeNull();

    // Binary Sim/Não (even 4 repeated items or padded with "Não se aplica") must NEVER become a scaleGroup
    const binarySchema: SmartFormSchema = {
      sections: [
        {
          id: 's_bin',
          title: 'Triagem',
          fields: ['b1', 'b2', 'b3', 'b4'].map((id) => ({
            id,
            label: `Pergunta ${id}`,
            type: 'single_choice' as const,
            options: [
              { value: 's', label: 'Sim' },
              { value: 'n', label: 'Não' },
              { value: 'na', label: 'Não se aplica' },
            ],
          })),
        },
      ],
    };
    const binOut = assignScaleGroups(binarySchema);
    expect(binOut.scaleGroups).toEqual([]);
    expect(binOut.sections[0].fields.every((f) => f.scaleGroupId === null)).toBe(true);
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
          { id: 'nome', printed: 'Primeiro nome da criança', plainQuestion: 'Qual é o primeiro nome de {crianca}?', example: null, audience: 'caregiver' },
          { id: 'data_teste', printed: 'Data do teste', plainQuestion: 'Data de hoje', audience: 'caregiver', autoValue: 'today' },
          { id: 'examinador', printed: 'Nome do examinador', plainQuestion: 'Nome do profissional', audience: 'professional' },
          { id: 'sexo', printed: 'Sexo', plainQuestion: 123 }, // invalid → ignored
          { id: 'ghost', printed: 'ghost', plainQuestion: 'not in form' }, // unknown id → ignored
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

  it('the user message sends short per-chunk IDs (c0..cN) and tells the model which fields belong to a scale', () => {
    const msg = buildCompileUserMessage(assignScaleGroups(widgetSchema()), 0, 50);
    expect(msg).toContain('"id":"c9","section":"Rotina","printed":"Item A","type":"single_choice","options":["x","y","z"],"scale":true');
    expect(msg).toContain('"id":"c0","section":"Rotina","printed":"Texto curto","type":"text","scale":false');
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
    const fields = applyWidgets([{ id: 'texto', printed: 'Texto curto', plainQuestion: 'Qual o nome?', widget: 'carrossel', widgetUnit: 'x' }]);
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

describe('Step 2 compiler safety invariants', () => {
  it('scopes updates strictly to the current chunk and maps short IDs c0..cN without cross-page overwrites', () => {
    const schema: SmartFormSchema = {
      formTitle: 'Anamnese',
      sections: [
        {
          id: 'p1',
          title: 'Medicação',
          fields: [
            { id: 'fld_1', label: 'DOSAGEM', originalLabel: 'DOSAGEM', type: 'text' },
            { id: 'fld_2', label: 'MOTIVO DA CONSULTA', originalLabel: 'MOTIVO DA CONSULTA', type: 'textarea' },
          ],
        },
        {
          id: 'p3',
          title: 'Parto',
          fields: [
            { id: 'fld_1_p3_2', label: 'Nasceu de cabeça?', originalLabel: 'NASCEU DE CABEÇA?', type: 'boolean' },
            { id: 'fld_2_p3_2', label: 'Foi cesariana?', originalLabel: 'FOI CESARIANA?', type: 'boolean' },
          ],
        },
      ],
    };

    const s0 = startCompile(schema);
    // Chunk 1 (cursor 0, size 2): uses short IDs c0, c1
    const s1 = applyCompileChunk(
      s0,
      {
        fields: [
          { id: 'c0', printed: 'DOSAGEM', plainQuestion: 'Quanto do remédio toma por vez?', audience: 'caregiver' },
          { id: 'c1', printed: 'MOTIVO DA CONSULTA', plainQuestion: 'Por que procurou a consulta?', audience: 'caregiver' },
        ],
      },
      2,
    );
    expect(s1.sections[0].fields[0].plainQuestion).toBe('Quanto do remédio toma por vez?');

    // Chunk 2 (cursor 2, size 2): even if model strips suffix and sends "fld_1", page 1 MUST NOT be overwritten!
    const s2 = applyCompileChunk(
      s1,
      {
        fields: [
          { id: 'fld_1', printed: 'DOSAGEM', plainQuestion: 'SOBRESCRITA INDEVIDA', audience: 'caregiver' },
          { id: 'c0', printed: 'NASCEU DE CABEÇA?', plainQuestion: 'A cabeça saiu primeiro no parto?', audience: 'caregiver' },
          { id: 'c1', printed: 'FOI CESARIANA?', plainQuestion: 'O parto foi por cirurgia cesariana?', audience: 'caregiver' },
        ],
      },
      2,
    );
    expect(s2.sections[0].fields[0].plainQuestion).toBe('Quanto do remédio toma por vez?');
    expect(s2.sections[1].fields[0].plainQuestion).toBe('A cabeça saiu primeiro no parto?');
    expect(s2.sections[1].fields[1].plainQuestion).toBe('O parto foi por cirurgia cesariana?');
  });

  it('normalizes {Criança} with cedilla to {crianca}', () => {
    expect(normalizeChildToken('Como {Criança} dorme?')).toBe('Como {crianca} dorme?');
    const s = startCompile(makeSchema());
    const next = applyCompileChunk(s, {
      fields: [{ id: 'c0', printed: 'Primeiro nome da criança', plainQuestion: 'Qual é o primeiro nome de {Criança}?' }],
    });
    expect(next.sections[0].fields[0].plainQuestion).toBe('Qual é o primeiro nome de {crianca}?');
  });

  it('blocks number widget on banking, phone, document, code and dosage fields', () => {
    for (const lbl of ['Nº da Agência', 'Conta Corrente', 'Telefone', 'CPF', 'CEP', 'CRM', 'Carteirinha', 'Dosagem']) {
      expect(isNumberWidgetBlocked({ label: lbl, originalLabel: lbl })).toBe(true);
      expect(isWidgetCompatible('number', { type: 'text', label: lbl, originalLabel: lbl })).toBe(false);
    }
    expect(isWidgetCompatible('number', { type: 'text', label: 'Quantas sessões por semana?', originalLabel: 'N.º de sessões semanais:' })).toBe(true);
  });

  it('rejects semantic drift in plainQuestion (subject swap, invented frequency, lost age milestone, inverted negation)', () => {
    // Subject swap during pregnancy
    expect(passesSemanticGuard('ECLÂMPSE', 'DOENÇAS DURANTE A GESTAÇÃO', '{crianca} teve eclampsia?')).toBe(false);
    // Invented frequency
    expect(passesSemanticGuard('VÔMITOS?', 'Saúde', '{crianca} vomita com frequência?')).toBe(false);
    // Lost age milestone
    expect(passesSemanticGuard('ANDOU?', 'MARCOS DO DESENVOLVIMENTO — COM QUE IDADE?', '{crianca} andou?')).toBe(false);
    expect(passesSemanticGuard('ANDOU?', 'MARCOS DO DESENVOLVIMENTO — COM QUE IDADE?', 'Com que idade {crianca} começou a andar?')).toBe(true);
    // Softened intensity
    expect(passesSemanticGuard('DORME EXAGERADAMENTE OU DORME MUITO POUCO?', 'Sono', '{crianca} dorme muito ou pouco?')).toBe(false);
    // Inverted pathology/negation
    expect(passesSemanticGuard('Possui alguma alteração na dentição?', 'Saúde bucal', 'Há dentição?')).toBe(false);
    // Identical to printed (redundant)
    expect(passesSemanticGuard('Nome:', 'Dados', 'Nome')).toBe(false);
  });

  it('refines audience safely: regex never marks office alone and caregiver questions stay caregiver', () => {
    // Explicit clinical markers stay professional
    expect(refineAudience({ label: 'Hipótese Diagnóstica', originalLabel: 'HIPÓTESE DIAGNÓSTICA:' }, 'Avaliação', 'Protocolo', 'caregiver')).toBe('professional');
    expect(refineAudience({ label: 'CRM', originalLabel: 'CRM:' }, 'Identificação do Profissional', 'Anexo', 'caregiver')).toBe('professional');
    // Regex alone NEVER marks 'office' (which hides the field); requires model 'office' + explicit internal marker
    expect(refineAudience({ label: 'Uso interno', originalLabel: 'USO INTERNO:' }, 'Cabeçalho', 'Ficha', 'caregiver')).toBe('caregiver');
    expect(refineAudience({ label: 'Uso interno', originalLabel: 'USO INTERNO:' }, 'Cabeçalho', 'Ficha', null)).toBe('caregiver');
    expect(refineAudience({ label: 'Uso interno', originalLabel: 'USO INTERNO:' }, 'Cabeçalho', 'Ficha', 'office')).toBe('office');
    // Cartão SUS, recepção, queixa principal, conduta em casa e perguntas da família em anamnese fonoaudiológica -> caregiver
    expect(refineAudience({ label: 'Cartão SUS', originalLabel: 'Nº Cartão SUS:' }, 'Identificação', 'Ficha', 'office')).toBe('caregiver');
    expect(refineAudience({ label: 'Recepção', originalLabel: 'Recepção:' }, 'Cabeçalho', 'Ficha', 'office')).toBe('caregiver');
    expect(refineAudience({ label: 'Queixa principal', originalLabel: 'Queixa principal:' }, 'História', 'Anamnese Fonoaudiológica', 'caregiver')).toBe('caregiver');
    expect(refineAudience({ label: 'Como é a conduta da criança em casa?', originalLabel: 'Como é a conduta da criança em casa?' }, 'Comportamento', 'Anamnese Fonoaudiológica', 'caregiver')).toBe('caregiver');
    expect(refineAudience({ label: 'Com que idade andou?', originalLabel: 'Com que idade andou?' }, 'Desenvolvimento Motor', 'Anamnese Fonoaudiológica', 'caregiver')).toBe('caregiver');
    expect(refineAudience({ label: 'Com que idade andou?', originalLabel: 'Com que idade andou?' }, 'Desenvolvimento Motor', 'Avaliação Fonoaudiológica', null)).toBe('caregiver');
    expect(refineAudience({ label: 'Nome do paciente', originalLabel: 'Nome completo do paciente:' }, 'Identificação', 'Avaliação Fonoaudiológica', 'caregiver')).toBe('caregiver');
  });

  it('discards entries whose printed echo belongs to a neighbor field and keeps the rest', () => {
    expect(COMPILER_SYSTEM_PROMPT).toContain('"printed"');

    // Direct helper checks
    expect(echoPointsToNeighbor('Mastigação:', 'Mastigação', ['Mastigação:', 'Deglutição:'])).toBe(false);
    expect(echoPointsToNeighbor('Mastigação:', 'Deglutição', ['Mastigação:', 'Deglutição:'])).toBe(true);
    expect(echoPointsToNeighbor('Nome do pai:', 'Nome da mãe:', ['Nome do pai:', 'Nome da mãe:'])).toBe(true);
    expect(echoPointsToNeighbor('Telefone residencial:', 'Telefone celular:', ['Telefone residencial:', 'Telefone celular:'])).toBe(true);
    // No proof of a slip: missing copy, text from nowhere, or a repeated label
    expect(echoPointsToNeighbor('Mastigação:', null, ['Mastigação:', 'Deglutição:'])).toBe(false);
    expect(echoPointsToNeighbor('Mastigação:', 'cópia exata do printed enviado', ['Mastigação:', 'Deglutição:'])).toBe(false);
    expect(echoPointsToNeighbor('Sessões semanais:', 'Sessões semanais', ['Sessões semanais:', 'Sessões semanais:'])).toBe(false);

    const photoSchema: SmartFormSchema = {
      formTitle: 'Anamnese Alimentar',
      sections: [
        {
          id: 'sec_1',
          title: 'Alimentação',
          fields: [
            { id: 'f1', label: 'Mastigação', originalLabel: 'Mastigação:', type: 'text' },
            { id: 'f2', label: 'Deglutição', originalLabel: 'Deglutição:', type: 'text' },
            { id: 'f3', label: 'Hábito intestinal', originalLabel: 'Hábito intestinal:', type: 'text' },
            { id: 'f4', label: 'Alergias alimentares', originalLabel: 'Alergias alimentares:', type: 'text' },
          ],
        },
      ],
    };

    const out = applyCompileChunk(startCompile(photoSchema), {
      fields: [
        // Matching printed echo → plainQuestion and example kept
        {
          id: 'c0',
          printed: 'Mastigação:',
          plainQuestion: 'Como {crianca} mastiga os alimentos?',
          example: 'Ex.: mastiga bem ou engole pedaços inteiros',
          audience: 'caregiver',
          widget: 'longtext',
        },
        // Neighbor slip: id is c1 (Deglutição) but model echoed c2 (Hábito intestinal) → whole slipped update discarded
        {
          id: 'c1',
          printed: 'Hábito intestinal:',
          plainQuestion: 'Como é o cocô de {crianca}?',
          example: 'Ex.: todos os dias, fezes macias',
          audience: 'professional',
          widget: 'date',
        },
        // Missing printed echo → no proof of a slip, help kept
        {
          id: 'c2',
          plainQuestion: 'Como funciona o intestino de {crianca}?',
          example: 'Ex.: vai ao banheiro todo dia',
          audience: 'caregiver',
        },
        // Punctuation/case variation only → kept
        {
          id: 'c3',
          printed: 'alergias alimentares',
          plainQuestion: '{crianca} tem alergia a algum alimento?',
          audience: 'caregiver',
        },
      ],
    });

    const [f1, f2, f3, f4] = out.sections[0].fields;
    expect(f1.plainQuestion).toBe('Como {crianca} mastiga os alimentos?');
    expect(f1.example).toBe('Ex.: mastiga bem ou engole pedaços inteiros');
    expect(f1.widget).toBe('longtext');

    // Slipped neighbor record completely rejected
    expect(f2.plainQuestion).toBeNull();
    expect(f2.example).toBeNull();
    expect(f2.audience).toBe('caregiver');
    expect(f2.widget).toBeUndefined();

    // Missing printed echo keeps the help, as before the echo existed
    expect(f3.plainQuestion).toBe('Como funciona o intestino de {crianca}?');

    // Minor case/punctuation echo accepted
    expect(f4.plainQuestion).toBe('{crianca} tem alergia a algum alimento?');
  });
});
