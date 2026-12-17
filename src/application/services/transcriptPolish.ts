import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { converseText, getSharedBedrockClient } from '../../infrastructure/ai/bedrockConverse';
import logger from '../../infrastructure/utils/logger';

const DEFAULT_MODEL_ID = 'us.amazon.nova-lite-v1:0';
// Runs inside the client's poll request: a slow model must not hold it.
const POLISH_TIMEOUT_MS = 8_000;
const MAX_POLISH_CHARS = 8_000;
const SHORT_CLIP_CHAR_CUSHION = 4;

const POLISH_SYSTEM_PROMPT = `Você revisa transcrições automáticas de áudio em português do Brasil, ditadas por quem cuida de uma criança autista ou neurodivergente.

Corrija SOMENTE:
- pontuação, letras maiúsculas e quebras de frase;
- palavras que o reconhecimento de voz claramente errou, quando o termo correto é óbvio pelo contexto. Exemplos de termos do cotidiano: TEA, TDAH, PEI, PDI, AT (acompanhante terapêutico), fono (fonoaudiologia), TO (terapia ocupacional), ABA, CAA, BPC, CIPTEA, laudo, crise, estereotipia, estereotipias, ecolalia, seletividade alimentar, sobrecarga sensorial, desregulação, integração sensorial, neuropediatra, psicopedagoga, e nomes de remédios (por exemplo risperidona, metilfenidato, Ritalina, Concerta, Venvanse, lisdexanfetamina, aripiprazol, melatonina, canabidiol, CBD).

Nunca:
- acrescente, resuma, interprete ou opine;
- troque o sentido, a ordem dos fatos ou a pessoa gramatical;
- corrija o jeito de falar de quem ditou além do necessário para ler bem.

Responda apenas com o texto revisado, sem aspas, sem comentários.`;

export type TranscriptPolisher = (raw: string) => Promise<string>;

export function polishEnabled(): boolean {
  return process.env.VOICE_TRANSCRIPT_POLISH !== 'off';
}

/**
 * The model is meant to fix punctuation and misheard words, not rewrite. A
 * reply much shorter or longer than the dictation means it summarised or
 * invented, so the caregiver's own words win.
 */
export function acceptPolished(raw: string, polished: string | undefined): string {
  const out = (polished ?? '')
    .trim()
    .replace(/^```(?:\w+)?\s*|\s*```$/g, '')
    .trim()
    .replace(/^["“]|["”]$/g, '')
    .trim();
  if (!out) return raw;
  const rawLen = Math.max(1, raw.trim().length);
  const minLen = Math.max(1, Math.floor(rawLen * 0.8) - SHORT_CLIP_CHAR_CUSHION);
  const maxLen = Math.ceil(rawLen * 1.3) + SHORT_CLIP_CHAR_CUSHION;
  if (out.length < minLen || out.length > maxLen) return raw;
  return out;
}

/**
 * Punctuation and vocabulary pass over a finished transcript. Never fails the
 * dictation: on any error, timeout or suspicious reply it returns the raw text.
 * Only the transcript goes to the model (no names, ids or profile data).
 */
export function createTranscriptPolisher(client?: BedrockRuntimeClient): TranscriptPolisher {
  return async (raw: string) => {
    const text = raw.trim();
    if (!polishEnabled() || text.length < 3 || text.length > MAX_POLISH_CHARS) return raw;
    try {
      const { text: reply, truncated } = await converseText({
        client: client ?? getSharedBedrockClient(),
        modelId: process.env.BEDROCK_VOICE_MODEL_ID || process.env.BEDROCK_MODEL_ID || DEFAULT_MODEL_ID,
        label: 'voice-note.polish',
        system: POLISH_SYSTEM_PROMPT,
        content: text,
        maxTokens: Math.min(2500, Math.ceil(text.length / 2) + 200),
        temperature: 0,
        timeoutMs: POLISH_TIMEOUT_MS,
      });
      if (truncated) return raw;
      return acceptPolished(raw, reply);
    } catch (e) {
      logger.warn('[voice-note.polish] kept raw transcript', { error: e instanceof Error ? e.name : 'unknown' });
      return raw;
    }
  };
}
