import { SignatureV4 } from '@smithy/signature-v4';
import { Sha256 } from '@aws-crypto/sha256-js';
import type { AwsCredentialIdentity, Provider } from '@smithy/types';
import { TranscribeClient } from '@aws-sdk/client-transcribe';
import { ServiceUnavailableError } from '../utils/errors/CustomErrors';

/** Raw 16-bit PCM, mono, 16 kHz: the format the browser sends. */
export const LIVE_SAMPLE_RATE = 16_000;
/** Long enough to open the socket on a slow phone; the stream itself may run past it. */
const URL_TTL_SECONDS = 60;
const PORT = 8443;
const PATH = '/stream-transcription-websocket';

export interface LiveTranscriptionSession {
  url: string;
  sampleRate: number;
  expiresAt: string;
}

/**
 * Presigns a WebSocket URL for Amazon Transcribe streaming, so the browser
 * can send the caregiver's voice straight to AWS and see the text while they
 * speak, with no audio stored anywhere.
 *
 * The URL is SigV4-signed for this one call (pt-BR, PCM 16 kHz) with the
 * backend's own role, and is good for opening a socket within a minute. It
 * carries the role's session token but never its secret, and the signature
 * covers the host, path and every query parameter, so it cannot be bent
 * into another call.
 */
export class LiveTranscriptionSigner {
  private readonly region: string;
  private readonly credentials: Provider<AwsCredentialIdentity> | AwsCredentialIdentity;

  constructor(options?: { region?: string; credentials?: AwsCredentialIdentity; now?: () => Date }) {
    const region = options?.region ?? process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
    if (!region) throw new ServiceUnavailableError('AWS region is not configured', 'Transcribe');
    this.region = region;
    // The SDK client resolves the same credential chain as the rest of the
    // backend (the Lambda role in production).
    this.credentials = options?.credentials ?? new TranscribeClient({ region }).config.credentials;
    this.now = options?.now ?? (() => new Date());
  }

  private readonly now: () => Date;

  async createSession(): Promise<LiveTranscriptionSession> {
    const hostname = `transcribestreaming.${this.region}.amazonaws.com`;
    const signer = new SignatureV4({
      service: 'transcribe',
      region: this.region,
      credentials: this.credentials,
      sha256: Sha256,
    });
    const signingDate = this.now();
    const signed = await signer.presign(
      {
        method: 'GET',
        protocol: 'wss:',
        hostname,
        port: PORT,
        path: PATH,
        headers: { host: `${hostname}:${PORT}` },
        query: {
          'language-code': 'pt-BR',
          'media-encoding': 'pcm',
          'sample-rate': String(LIVE_SAMPLE_RATE),
          // Partial results settle sooner and flicker less.
          'enable-partial-results-stabilization': 'true',
          'partial-results-stability': 'medium',
        },
      },
      { expiresIn: URL_TTL_SECONDS, signingDate },
    );

    const query = Object.entries(signed.query ?? {})
      .flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x]) : [[k, v ?? '']]))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&');
    return {
      url: `wss://${hostname}:${PORT}${PATH}?${query}`,
      sampleRate: LIVE_SAMPLE_RATE,
      expiresAt: new Date(signingDate.getTime() + URL_TTL_SECONDS * 1000).toISOString(),
    };
  }
}
