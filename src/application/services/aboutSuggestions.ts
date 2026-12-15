/**
 * Sugestões para a página "Quem eu sou", tiradas de dados que a família já
 * registrou (aprendizados e notas de cuidado). Função pura: nada aqui é
 * publicado; a família aceita uma a uma.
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
  source: 'learning' | 'care_notes';
  /** Texto pronto: título do aprendizado ou nota de cuidado. */
  text: string;
}

export interface SuggestionInputs {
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
    const id = `${s.section}|${s.text.toLowerCase()}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
