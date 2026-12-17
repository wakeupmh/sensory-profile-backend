import { LiveTranscriptionSigner, LIVE_SAMPLE_RATE } from '../LiveTranscriptionSigner';

const credentials = {
  accessKeyId: 'AKIDEXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY',
  sessionToken: 'session/token+value',
};
const now = () => new Date('2026-12-17T12:00:00Z');

describe('LiveTranscriptionSigner', () => {
  test('presigns a pt-BR, 16 kHz PCM streaming URL for the configured region', async () => {
    const session = await new LiveTranscriptionSigner({ region: 'us-east-1', credentials, now }).createSession();
    const url = new URL(session.url);

    expect(url.protocol).toBe('wss:');
    expect(url.host).toBe('transcribestreaming.us-east-1.amazonaws.com:8443');
    expect(url.pathname).toBe('/stream-transcription-websocket');
    expect(url.searchParams.get('language-code')).toBe('pt-BR');
    expect(url.searchParams.get('media-encoding')).toBe('pcm');
    expect(url.searchParams.get('sample-rate')).toBe(String(LIVE_SAMPLE_RATE));
    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(url.searchParams.get('X-Amz-Credential')).toBe('AKIDEXAMPLE/20261217/us-east-1/transcribe/aws4_request');
    expect(url.searchParams.get('X-Amz-Date')).toBe('20261217T120000Z');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('60');
    expect(url.searchParams.get('X-Amz-Security-Token')).toBe('session/token+value');
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    expect(session.expiresAt).toBe('2026-12-17T12:01:00.000Z');
  });

  test('never puts the secret key in the URL', async () => {
    const session = await new LiveTranscriptionSigner({ region: 'us-east-1', credentials, now }).createSession();
    expect(session.url).not.toContain(credentials.secretAccessKey);
    expect(decodeURIComponent(session.url)).not.toContain(credentials.secretAccessKey);
  });

  test('the signature is deterministic for the same inputs and changes with the region', async () => {
    const a = await new LiveTranscriptionSigner({ region: 'us-east-1', credentials, now }).createSession();
    const b = await new LiveTranscriptionSigner({ region: 'us-east-1', credentials, now }).createSession();
    const c = await new LiveTranscriptionSigner({ region: 'sa-east-1', credentials, now }).createSession();
    expect(a.url).toBe(b.url);
    expect(new URL(c.url).searchParams.get('X-Amz-Signature')).not.toBe(new URL(a.url).searchParams.get('X-Amz-Signature'));
  });
});
