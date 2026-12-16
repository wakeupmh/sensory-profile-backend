import {
  extractTranscript,
  mimeToAudioExtension,
  pollTranscriptionJob,
} from '../TranscriptionService';

describe('TranscriptionService shared helpers', () => {
  test('mimeToAudioExtension maps supported audio MIME types', () => {
    expect(mimeToAudioExtension('audio/mp4')).toBe('mp4');
    expect(mimeToAudioExtension('audio/mpeg')).toBe('mp3');
    expect(mimeToAudioExtension('audio/ogg;codecs=opus')).toBe('ogg');
    expect(mimeToAudioExtension('audio/wav')).toBe('wav');
    expect(mimeToAudioExtension('audio/flac')).toBe('flac');
    expect(mimeToAudioExtension('audio/webm')).toBe('webm');
    expect(mimeToAudioExtension('audio/x-m4a')).toBe('m4a');
    expect(mimeToAudioExtension('audio/aac')).toBe('m4a');
  });

  test('extractTranscript parses Transcribe JSON and tolerates invalid input', () => {
    const valid = JSON.stringify({
      results: { transcripts: [{ transcript: 'Olá' }, { transcript: 'mundo' }] },
    });
    expect(extractTranscript(valid)).toBe('Olá mundo');
    expect(extractTranscript('invalid-json')).toBe('');
  });

  test('pollTranscriptionJob handles in-progress, failed, empty, and ready states', async () => {
    const storage = {
      getObjectText: jest.fn().mockResolvedValue(
        JSON.stringify({ results: { transcripts: [{ transcript: 'Texto transcrito' }] } }),
      ),
    };

    const inProgress = await pollTranscriptionJob(
      { getJob: jest.fn().mockResolvedValue({ status: 'in-progress' }) },
      storage,
      'job-1',
      null,
    );
    expect(inProgress).toEqual({ status: 'in-progress' });

    const failed = await pollTranscriptionJob(
      { getJob: jest.fn().mockResolvedValue({ status: 'failed', failureReason: 'bad audio' }) },
      storage,
      'job-1',
      null,
    );
    expect(failed).toEqual({ status: 'failed', reason: 'Transcrição falhou: bad audio' });

    const claimedElsewhere = await pollTranscriptionJob(
      { getJob: jest.fn().mockResolvedValue({ status: 'completed', outputKey: 'k.json' }) },
      storage,
      'job-1',
      null,
      async () => false,
    );
    expect(claimedElsewhere).toEqual({ status: 'claimed-elsewhere' });

    const ready = await pollTranscriptionJob(
      { getJob: jest.fn().mockResolvedValue({ status: 'completed', outputKey: 'k.json' }) },
      storage,
      'job-1',
      null,
      async () => true,
    );
    expect(ready).toEqual({ status: 'ready', transcript: 'Texto transcrito' });
  });
});
