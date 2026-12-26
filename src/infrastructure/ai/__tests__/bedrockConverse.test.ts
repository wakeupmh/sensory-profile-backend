import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { ServiceUnavailableError } from '../../utils/errors/CustomErrors';
import logger from '../../utils/logger';
import {
  converseText,
  extractJsonArraySlice,
  extractJsonObjectSlice,
  promptCacheEnabled,
  recoverTruncatedJsonObject,
} from '../bedrockConverse';

jest.mock('../../utils/logger', () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const reply = (text: string, stopReason = 'end_turn') => ({
  output: { message: { role: 'assistant', content: [{ text }] } },
  stopReason,
  usage: { inputTokens: 1200, outputTokens: 80, cacheReadInputTokens: 1100, cacheWriteInputTokens: 0 },
});

function harness(...responses: unknown[]) {
  const send = jest.fn();
  for (const r of responses) {
    if (r instanceof Error) send.mockRejectedValueOnce(r);
    else send.mockResolvedValueOnce(r);
  }
  return { send, client: { send } as unknown as BedrockRuntimeClient };
}

const NOVA = 'us.amazon.nova-lite-v1:0';

describe('converseText', () => {
  const env = process.env.BEDROCK_PROMPT_CACHE;
  afterEach(() => {
    process.env.BEDROCK_PROMPT_CACHE = env;
    jest.clearAllMocks();
  });

  it('caches the system prompt and the shared context, and leaves the changing part after them', async () => {
    const { send, client } = harness(reply('ok'));
    const result = await converseText({
      client,
      modelId: NOVA,
      label: 't',
      system: 'SYS',
      cachedContext: 'DATA',
      content: 'QUESTION',
      maxTokens: 100,
      temperature: 0.2,
    });

    expect(result).toMatchObject({
      text: 'ok',
      truncated: false,
      usage: { inputTokens: 1200, outputTokens: 80, cacheReadInputTokens: 1100, cacheWriteInputTokens: 0 },
    });
    expect(typeof result.latencyMs).toBe('number');
    const input = send.mock.calls[0][0].input;
    expect(input.modelId).toBe(NOVA);
    expect(input.system).toEqual([{ text: 'SYS' }, { cachePoint: { type: 'default' } }]);
    expect(input.messages).toEqual([
      {
        role: 'user',
        content: [{ text: 'DATA' }, { cachePoint: { type: 'default' } }, { text: 'QUESTION' }],
      },
    ]);
    expect(input.inferenceConfig).toEqual({ maxTokens: 100, temperature: 0.2 });
    // Each call is bounded in time.
    expect(send.mock.calls[0][1].abortSignal).toBeDefined();
    // Usage is logged (counts only), so cache hits can be seen in production.
    expect(String((logger.info as jest.Mock).mock.calls[0][0])).toContain('cacheRead=1100');
  });

  it('sends no cachePoint to a model family that does not support it, or when turned off', async () => {
    const a = harness(reply('ok'));
    await converseText({ client: a.client, modelId: 'meta.llama3-70b', label: 't', system: 'S', content: 'Q', maxTokens: 10 });
    expect(a.send.mock.calls[0][0].input.system).toEqual([{ text: 'S' }]);

    process.env.BEDROCK_PROMPT_CACHE = 'off';
    expect(promptCacheEnabled(NOVA)).toBe(false);
  });

  it('retries once without cache when the model rejects cachePoint, and stops sending it', async () => {
    const rejection = Object.assign(new Error('This model does not support prompt caching'), {
      name: 'ValidationException',
    });
    const modelId = 'us.anthropic.claude-old-v1:0';
    const { send, client } = harness(rejection, reply('ok'), reply('again'));

    await expect(
      converseText({ client, modelId, label: 't', system: 'S', content: 'Q', maxTokens: 10 }),
    ).resolves.toMatchObject({ text: 'ok', truncated: false });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0].input.system).toEqual([{ text: 'S' }]);

    await converseText({ client, modelId, label: 't', system: 'S', content: 'Q', maxTokens: 10 });
    expect(send.mock.calls[2][0].input.system).toEqual([{ text: 'S' }]);
  });

  it('flags output cut at maxTokens', async () => {
    const { client } = harness(reply('{"a":', 'max_tokens'));
    const result = await converseText({ client, modelId: NOVA, label: 't', system: 'S', content: 'Q', maxTokens: 5 });
    expect(result.truncated).toBe(true);
  });

  it('maps failures and empty replies to 503 and logs only the error name', async () => {
    const err = Object.assign(new Error('quoted health data'), { name: 'ThrottlingException' });
    const a = harness(err);
    await expect(
      converseText({ client: a.client, modelId: NOVA, label: 't', system: 'S', content: 'Q', maxTokens: 5 }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
    const warns = (logger.warn as jest.Mock).mock.calls.map((c) => String(c[0])).join('\n');
    expect(warns).toContain('ThrottlingException');
    expect(warns).not.toContain('quoted health data');

    const b = harness({ output: { message: { content: [] } } });
    await expect(
      converseText({ client: b.client, modelId: NOVA, label: 't', system: 'S', content: 'Q', maxTokens: 5 }),
    ).rejects.toBeInstanceOf(ServiceUnavailableError);
  });
});

describe('JSON slicing', () => {
  it('finds the JSON inside fences or prose', () => {
    expect(extractJsonObjectSlice('Claro!\n```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(extractJsonArraySlice('aqui: [1,2] fim')).toBe('[1,2]');
    expect(() => extractJsonObjectSlice('nada')).toThrow();
  });
});

describe('recoverTruncatedJsonObject', () => {
  it('keeps the complete fields and closes what was left open', () => {
    const cut =
      '{"formTitle":"Ficha","sections":[{"id":"s1","fields":[{"id":"f1","label":"Nome"},{"id":"f2","label":"Nasc';
    expect(recoverTruncatedJsonObject(cut)).toEqual({
      formTitle: 'Ficha',
      sections: [{ id: 's1', fields: [{ id: 'f1', label: 'Nome' }] }],
    });
  });

  it('ignores brackets inside strings', () => {
    const cut = '{"sections":[{"id":"s1","fields":[{"id":"f1","label":"Use [x] ou {y}"}]},{"id":"s2","fie';
    expect(recoverTruncatedJsonObject(cut)).toEqual({
      sections: [{ id: 's1', fields: [{ id: 'f1', label: 'Use [x] ou {y}' }] }],
    });
  });

  it('returns a complete object as is, and null when nothing complete exists', () => {
    expect(recoverTruncatedJsonObject('ok: {"a":1} fim')).toEqual({ a: 1 });
    expect(recoverTruncatedJsonObject('{"formTitle":"Fic')).toBeNull();
  });
});
