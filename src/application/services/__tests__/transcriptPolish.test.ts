import type { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { acceptPolished, createTranscriptPolisher } from '../transcriptPolish';

const reply = (text: string, stopReason = 'end_turn') => ({
  output: { message: { content: [{ text }] } },
  stopReason,
  usage: {},
});

function polisherWith(send: jest.Mock) {
  return createTranscriptPolisher({ send } as unknown as BedrockRuntimeClient);
}

describe('transcript polish', () => {
  const RAW = 'hoje ele foi na fono e na to depois tomou a risperidona as oito';

  afterEach(() => {
    delete process.env.VOICE_TRANSCRIPT_POLISH;
  });

  it('returns the punctuated text, uses Nova Lite with prompt caching, and sends only the transcript', async () => {
    const send = jest.fn().mockResolvedValue(
      reply('Hoje foi na fono e na TO; depois tomou a risperidona às oito.'),
    );
    const out = await polisherWith(send)(RAW);
    expect(out).toBe('Hoje foi na fono e na TO; depois tomou a risperidona às oito.');
    const input = send.mock.calls[0][0].input;
    expect(input.modelId).toBe('us.amazon.nova-lite-v1:0');
    expect(input.system).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining('estereotipia') }),
        expect.objectContaining({ cachePoint: { type: 'default' } }),
      ]),
    );
    expect(JSON.stringify(input.messages)).toContain(RAW);
    expect(input.inferenceConfig.temperature).toBe(0);
  });

  it('keeps the raw words when the model fails, cuts or rewrites', async () => {
    expect(await polisherWith(jest.fn().mockRejectedValue(new Error('down')))(RAW)).toBe(RAW);
    expect(await polisherWith(jest.fn().mockResolvedValue(reply('Hoje foi', 'max_tokens')))(RAW)).toBe(RAW);
    expect(await polisherWith(jest.fn().mockResolvedValue(reply('Dia bom.')))(RAW)).toBe(RAW);
  });

  it('does not call the model when switched off or for tiny clips', async () => {
    const send = jest.fn();
    process.env.VOICE_TRANSCRIPT_POLISH = 'off';
    expect(await polisherWith(send)(RAW)).toBe(RAW);
    delete process.env.VOICE_TRANSCRIPT_POLISH;
    expect(await polisherWith(send)('ok')).toBe('ok');
    expect(send).not.toHaveBeenCalled();
  });

  it('acceptPolished strips wrapping quotes/fences, tolerates short acronyms, and rejects empty replies', () => {
    expect(acceptPolished('oi tudo bem', '"Oi, tudo bem?"')).toBe('Oi, tudo bem?');
    expect(acceptPolished('oi tudo bem', '```text\nOi, tudo bem?\n```')).toBe('Oi, tudo bem?');
    expect(acceptPolished('t d a h', 'TDAH.')).toBe('TDAH.');
    expect(acceptPolished('sim', 'Sim.')).toBe('Sim.');
    expect(acceptPolished('teve crise e estereotipia', 'Teve crise e estereotipia.')).toBe('Teve crise e estereotipia.');
    expect(acceptPolished('oi tudo bem', '  ')).toBe('oi tudo bem');
  });
});
