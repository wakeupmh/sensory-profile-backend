import express, { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import { VoiceNoteController, LiveDictation } from '../VoiceNoteController';
import { createVoiceNoteSchema } from '../../validations/voiceNoteValidation';
import { errorHandler } from '../../../../infrastructure/utils/errors/ErrorHandler';

function build(live: LiveDictation | undefined, userId: string | null = 'user-1') {
  const c = new VoiceNoteController({} as never, live);
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    if (userId) req.userId = userId;
    next();
  });
  app.post('/live', c.startLive);
  app.post('/polish', c.polish);
  app.use(errorHandler);
  return app;
}

const session = { url: 'wss://transcribestreaming.us-east-1.amazonaws.com:8443/x', sampleRate: 16000, expiresAt: 'z' };

describe('live dictation routes', () => {
  test('POST /live returns a streaming session', async () => {
    const res = await request(build({ createSession: async () => session, polish: async (t) => t })).post('/live').expect(200);
    expect(res.body.data).toEqual(session);
  });

  test('POST /live answers 503 when live transcription is off, so the client records instead', async () => {
    await request(build({ createSession: null, polish: async (t) => t })).post('/live').expect(503);
  });

  test('POST /live needs a session', async () => {
    await request(build({ createSession: async () => session, polish: async (t) => t }, null)).post('/live').expect(401);
  });

  test('POST /polish returns the polished text', async () => {
    const polish = jest.fn(async (t: string) => `${t}.`);
    const res = await request(build({ createSession: null, polish })).post('/polish').send({ text: '  dormiu mal ' }).expect(200);
    expect(polish).toHaveBeenCalledWith('dormiu mal');
    expect(res.body.data).toEqual({ text: 'dormiu mal.' });
  });

  test('POST /polish refuses empty or oversized text', async () => {
    const app = build({ createSession: null, polish: async (t) => t });
    await request(app).post('/polish').send({ text: '   ' }).expect(400);
    await request(app).post('/polish').send({ text: 'a'.repeat(8001) }).expect(400);
  });

  test('createVoiceNoteSchema normalizes iOS Safari video/mp4 and codec suffixes', () => {
    expect(createVoiceNoteSchema.parse({ mimeType: 'video/mp4' }).mimeType).toBe('audio/mp4');
    expect(createVoiceNoteSchema.parse({ mimeType: 'audio/mp4;codecs=mp4a.40.2' }).mimeType).toBe('audio/mp4');
    expect(createVoiceNoteSchema.parse({ mimeType: 'video/webm;codecs=opus' }).mimeType).toBe('audio/webm');
    expect(createVoiceNoteSchema.parse({ mimeType: 'audio/x-m4a' }).mimeType).toBe('audio/x-m4a');
    expect(() => createVoiceNoteSchema.parse({ mimeType: 'image/png' })).toThrow();
  });
});
