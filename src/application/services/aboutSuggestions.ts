/**
 * Sugestões para a página "Quem eu sou", tiradas de dados que a família já
 * registrou. Função pura: nada aqui é publicado; a família aceita uma a uma.
 */

export const ABOUT_SECTIONS = [
  'likes',
  'calms',
  'bothers',
  'communication',
  'helps',
  'important',
] as const;
export type AboutSection = (typeof ABOUT_SECTIONS)[number];

export interface AboutSuggestion {
  section: AboutSection;
  source: 'sensory_profile' | 'learning' | 'care_notes';
  /** Chave de tradução no front (sensory_profile), ou ausente. */
  key?: string;
  /** Texto pronto (aprendizados e notas de cuidado), ou ausente. */
  text?: string;
}

/** Itens por seção do SP-2 (crianca-3-14) que contam no escore bruto. */
const SP2_SECTIONS: Record<string, { column: string; items: number; key: string }> = {
  auditory: { column: 'auditory_processing_raw_score', items: 8, key: 'about.suggest.sensory.auditory' },
  visual: { column: 'visual_processing_raw_score', items: 6, key: 'about.suggest.sensory.visual' },
  tactile: { column: 'tactile_processing_raw_score', items: 11, key: 'about.suggest.sensory.tactile' },
  movement: { column: 'movement_processing_raw_score', items: 8, key: 'about.suggest.sensory.movement' },
  oral: { column: 'oral_sensitivity_processing_raw_score', items: 10, key: 'about.suggest.sensory.oral' },
};

/**
 * "Alto" = média por item de "frequentemente" para cima (≥ 3,5 numa escala de
 * 1 a 5). Não é uma classificação clínica: é só um gatilho para sugerir uma
 * frase que a família confirma ou ignora.
 */
export const SENSORY_HIGH_AVERAGE = 3.5;

export interface SuggestionInputs {
  /** Última avaliação SP-2, colunas *_raw_score, ou null. */
  sensory: Record<string, unknown> | null;
  /** Aprendizados ativos que funcionaram. */
  learnings: Array<{ title: string; category: string }>;
  sensoryTriggers: string | null;
  calmingStrategies: string | null;
}

const LEARNING_SECTION: Record<string, AboutSection> = {
  school: 'helps',
  communication: 'communication',
  routine: 'helps',
  sensory: 'calms',
  behavior: 'calms',
  therapy: 'helps',
  medical: 'important',
};

function splitNotes(text: string | null): string[] {
  if (!text) return [];
  return text
    .split(/[\n;•]+/)
    .map((s) => s.trim().replace(/^[-*]\s*/, ''))
    .filter((s) => s.length > 0 && s.length <= 300);
}

export function buildAboutSuggestions(input: SuggestionInputs): AboutSuggestion[] {
  const out: AboutSuggestion[] = [];

  if (input.sensory) {
    for (const def of Object.values(SP2_SECTIONS)) {
      const raw = Number(input.sensory[def.column]);
      if (Number.isFinite(raw) && raw > 0 && raw / def.items >= SENSORY_HIGH_AVERAGE) {
        out.push({ section: 'bothers', source: 'sensory_profile', key: def.key });
      }
    }
  }

  for (const text of splitNotes(input.sensoryTriggers)) {
    out.push({ section: 'bothers', source: 'care_notes', text });
  }
  for (const text of splitNotes(input.calmingStrategies)) {
    out.push({ section: 'calms', source: 'care_notes', text });
  }

  for (const l of input.learnings) {
    const section = LEARNING_SECTION[l.category] ?? 'helps';
    out.push({ section, source: 'learning', text: l.title });
  }

  // Sem repetição: a mesma frase não aparece duas vezes na mesma seção.
  const seen = new Set<string>();
  return out.filter((s) => {
    const id = `${s.section}|${(s.key ?? s.text ?? '').toLowerCase()}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
