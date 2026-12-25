import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
  type SystemContentBlock,
} from '@aws-sdk/client-bedrock-runtime';
import { ServiceUnavailableError } from '../utils/errors/CustomErrors';
import logger from '../utils/logger';

/**
 * One way to talk to Bedrock: the Converse API, which speaks the same request
 * shape to every model family. The model can then be swapped by env var
 * (Nova, Claude, ...) without touching the services that call it.
 */

export const AI_UNAVAILABLE_MESSAGE = 'Serviço de IA temporariamente indisponível. Tente novamente.';

const DEFAULT_TIMEOUT_MS = 45_000;

// Families whose Converse endpoint accepts cachePoint blocks. Anything else
// gets the same request without them.
const CACHE_CAPABLE_MODEL = /(anthropic\.claude|amazon\.nova)/i;
// Models that rejected a cachePoint at runtime; they are not sent one again.
const cacheRejectedModels = new Set<string>();

let sharedClient: BedrockRuntimeClient | null = null;

/**
 * Lazily built so a missing region fails only the AI endpoint that needs it,
 * not the whole server at boot. The SDK retries throttling and 5xx itself;
 * adaptive mode also slows down when Bedrock says we are going too fast.
 */
export function getSharedBedrockClient(): BedrockRuntimeClient {
  if (sharedClient) return sharedClient;
  const region = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION;
  if (!region) {
    // The cause stays in the logs; the person using the app sees plain copy.
    logger.error('[bedrock] AWS_REGION is not configured');
    throw new ServiceUnavailableError(AI_UNAVAILABLE_MESSAGE, 'bedrock');
  }
  sharedClient = new BedrockRuntimeClient({ region, maxAttempts: 3, retryMode: 'adaptive' });
  return sharedClient;
}

export function promptCacheEnabled(modelId: string): boolean {
  if (process.env.BEDROCK_PROMPT_CACHE === 'off') return false;
  return CACHE_CAPABLE_MODEL.test(modelId) && !cacheRejectedModels.has(modelId);
}

export function extractConverseText(response: unknown): string | undefined {
  const r = response as { output?: { message?: { content?: Array<{ text?: string }> } } };
  const parts = r?.output?.message?.content
    ?.map((b) => b.text)
    .filter((t): t is string => typeof t === 'string' && t.length > 0);
  return parts && parts.length > 0 ? parts.join('') : undefined;
}

export interface ConverseTextRequest {
  client: BedrockRuntimeClient;
  modelId: string;
  /** Short tag for logs, e.g. "ai-summary.brief". Never content. */
  label: string;
  /** Static instructions. Kept identical between calls so it can be cached. */
  system: string;
  /**
   * Optional stable prefix of the user turn (e.g. the child's data block that
   * several questions share). Cached right after, so follow-up calls only pay
   * for what changes.
   */
  cachedContext?: string;
  /** The part of the user turn that changes on every call. */
  content: string | ContentBlock[];
  maxTokens: number;
  temperature?: number;
  timeoutMs?: number;
}

export interface BedrockTokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheWriteInputTokens: number;
}

/**
 * Estimates AWS Bedrock on-demand USD cost for one Converse call based on
 * published per-1M-token rates (us-east-1 cross-region inference profiles).
 */
export function estimateBedrockCostUsd(modelId: string, usage: BedrockTokenUsage): number {
  const id = modelId.toLowerCase();
  // Rates in USD per 1,000,000 tokens
  let inRate = 0.06;
  let outRate = 0.24;
  let cacheReadRate = 0.015;
  let cacheWriteRate = 0.06;

  if (id.includes('claude-sonnet-4')) {
    inRate = 3.0;
    outRate = 15.0;
    cacheReadRate = 0.3;
    cacheWriteRate = 3.75;
  } else if (id.includes('claude-haiku-4')) {
    inRate = 1.0;
    outRate = 5.0;
    cacheReadRate = 0.1;
    cacheWriteRate = 1.25;
  } else if (id.includes('nova-pro')) {
    inRate = 0.8;
    outRate = 3.2;
    cacheReadRate = 0.2;
    cacheWriteRate = 0.8;
  }

  const usd =
    (usage.inputTokens * inRate +
      usage.outputTokens * outRate +
      usage.cacheReadInputTokens * cacheReadRate +
      usage.cacheWriteInputTokens * cacheWriteRate) /
    1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

export interface ConverseTextResult {
  text: string;
  /** True when the model stopped at maxTokens: the text is cut short. */
  truncated: boolean;
  usage: BedrockTokenUsage;
  latencyMs: number;
}

function buildRequest(req: ConverseTextRequest, withCache: boolean) {
  const system: SystemContentBlock[] = [{ text: req.system }];
  if (withCache) system.push({ cachePoint: { type: 'default' } });

  const content: ContentBlock[] = [];
  if (req.cachedContext) {
    content.push({ text: req.cachedContext });
    if (withCache) content.push({ cachePoint: { type: 'default' } });
  }
  if (typeof req.content === 'string') content.push({ text: req.content });
  else content.push(...req.content);

  return new ConverseCommand({
    modelId: req.modelId,
    system,
    messages: [{ role: 'user', content }],
    inferenceConfig: {
      maxTokens: req.maxTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    },
  });
}

function isCacheRejection(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'ValidationException' && /cach/i.test(error.message);
}

/**
 * Sends one Converse turn and returns its text. Every failure becomes a 503
 * with plain copy; only the error name is logged, because a message or
 * payload can quote health data.
 */
export async function converseText(req: ConverseTextRequest): Promise<ConverseTextResult> {
  const started = Date.now();
  let withCache = promptCacheEnabled(req.modelId);

  const send = () =>
    req.client.send(buildRequest(req, withCache), {
      abortSignal: AbortSignal.timeout(req.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });

  let response: Awaited<ReturnType<typeof send>>;
  try {
    try {
      response = await send();
    } catch (error) {
      if (!withCache || !isCacheRejection(error)) throw error;
      cacheRejectedModels.add(req.modelId);
      withCache = false;
      logger.warn(`[bedrock] ${req.label}: model rejected cachePoint, retrying without cache`);
      response = await send();
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : 'UnknownError';
    logger.warn(`[bedrock] ${req.label}: request failed error=${name}`);
    throw new ServiceUnavailableError(
      AI_UNAVAILABLE_MESSAGE,
      'bedrock',
      error instanceof Error ? error : new Error(String(error)),
    );
  }

  const rawUsage = (response as { usage?: Record<string, number | undefined> }).usage ?? {};
  const usage: BedrockTokenUsage = {
    inputTokens: rawUsage.inputTokens ?? 0,
    outputTokens: rawUsage.outputTokens ?? 0,
    cacheReadInputTokens: rawUsage.cacheReadInputTokens ?? 0,
    cacheWriteInputTokens: rawUsage.cacheWriteInputTokens ?? 0,
  };
  const latencyMs = Date.now() - started;
  const costUsd = estimateBedrockCostUsd(req.modelId, usage);
  const stopReason = (response as { stopReason?: string }).stopReason;
  logger.info(
    `[bedrock] ${req.label} model=${req.modelId} ms=${latencyMs} stop=${stopReason ?? '-'} ` +
      `in=${rawUsage.inputTokens ?? '-'} out=${rawUsage.outputTokens ?? '-'} ` +
      `cacheRead=${usage.cacheReadInputTokens} cacheWrite=${usage.cacheWriteInputTokens} costUsd=${costUsd.toFixed(6)}`,
  );

  const text = extractConverseText(response);
  if (!text) {
    logger.warn(`[bedrock] ${req.label}: empty response`);
    throw new ServiceUnavailableError(AI_UNAVAILABLE_MESSAGE, 'bedrock');
  }
  return { text, truncated: stopReason === 'max_tokens', usage, latencyMs };
}

/** First {...} in a reply, tolerating ```json fences and prose around it. */
export function extractJsonObjectSlice(raw: string): string {
  return sliceBetween(raw, '{', '}');
}

/** First [...] in a reply, tolerating ```json fences and prose around it. */
export function extractJsonArraySlice(raw: string): string {
  return sliceBetween(raw, '[', ']');
}

function sliceBetween(raw: string, open: string, close: string): string {
  const trimmed = raw.trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  const start = candidate.indexOf(open);
  const end = candidate.lastIndexOf(close);
  if (start === -1 || end <= start) throw new Error('sem JSON');
  return candidate.slice(start, end + 1);
}

/**
 * Best effort for a JSON object cut off at the token limit: keeps everything
 * up to the last complete array item or object member and closes the open
 * brackets. Returns null when nothing complete can be saved.
 */
export function recoverTruncatedJsonObject(raw: string): unknown | null {
  const start = raw.indexOf('{');
  if (start === -1) return null;
  const text = raw.slice(start);

  const stack: string[] = [];
  const cuts: Array<{ end: number; open: string[] }> = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{' || ch === '[') stack.push(ch);
    else if (ch === '}' || ch === ']') {
      stack.pop();
      // A complete value just closed: cutting here leaves valid JSON once the
      // still-open brackets are closed.
      if (stack.length > 0) cuts.push({ end: i + 1, open: [...stack] });
      else return safeParse(text.slice(0, i + 1));
    }
  }

  for (let k = cuts.length - 1, tries = 0; k >= 0 && tries < 200; k -= 1, tries += 1) {
    const { end, open } = cuts[k];
    const closers = open.reverse().map((b) => (b === '{' ? '}' : ']')).join('');
    const parsed = safeParse(text.slice(0, end) + closers);
    if (parsed !== null) return parsed;
  }
  return null;
}

function safeParse(s: string): unknown | null {
  try {
    return JSON.parse(s) as unknown;
  } catch {
    return null;
  }
}
