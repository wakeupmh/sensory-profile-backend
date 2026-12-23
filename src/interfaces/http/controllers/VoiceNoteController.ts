import { Request, Response } from 'express';
import { VoiceNoteService } from '../../../application/services/VoiceNoteService';
import { createVoiceNoteSchema, polishTranscriptSchema, sortSpeechSchema } from '../validations/voiceNoteValidation';
import type { SpeechSorter } from '../../../application/services/speechSort';
import { addDays, appDay } from '../../../infrastructure/utils/date';
import type { TranscriptPolisher } from '../../../application/services/transcriptPolish';
import type { LiveTranscriptionSession } from '../../../infrastructure/transcription/LiveTranscriptionSigner';
import { ServiceUnavailableError } from '../../../infrastructure/utils/errors/CustomErrors';
import { asyncHandler } from '../../../infrastructure/utils/errors/ErrorHandler';
import logger from '../../../infrastructure/utils/logger';
import { assertValidId, requireUserId } from './controllerUtils';
import { jsonResponse } from '../utils/response';

export interface LiveDictation {
  /** Null when live transcription is switched off: the client then records and uploads. */
  createSession: (() => Promise<LiveTranscriptionSession>) | null;
  polish: TranscriptPolisher;
}

export class VoiceNoteController {
  constructor(
    private readonly service: VoiceNoteService,
    private readonly live?: LiveDictation,
    private readonly sorter?: SpeechSorter,
  ) {}

  /** A one-minute URL for the browser to stream the dictation straight to Transcribe. */
  startLive = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    if (!this.live?.createSession) {
      throw new ServiceUnavailableError('Transcrição ao vivo indisponível', 'Transcribe');
    }
    logger.info(`[voiceNote.live] userId=${userId}`);
    jsonResponse(res, await this.live.createSession());
  });

  /**
   * Punctuation pass for text that was transcribed live. The polisher already
   * falls back to the text it was given on any error, so this never fails a
   * dictation that the caregiver can already see.
   */
  polish = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    requireUserId(req);
    const { text } = polishTranscriptSchema.parse(req.body);
    const polished = this.live ? await this.live.polish(text) : text;
    jsonResponse(res, { text: polished });
  });

  /**
   * "Conta pra Vela": separa a fala em itens para a pessoa conferir. Não grava nada e
   * não recebe a criança: quem guarda é a tela, item por item, depois do sim.
   */
  sort = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    requireUserId(req);
    if (!this.sorter) throw new ServiceUnavailableError('Separação da fala indisponível', 'bedrock');
    const { text, today, doses } = sortSpeechSchema.parse(req.body);
    // O dia é o do aparelho; fora de um dia de diferença é relógio errado.
    const here = appDay();
    const trusted = today && today >= addDays(here, -1) && today <= addDays(here, 1) ? today : here;
    res.setHeader('Cache-Control', 'no-store');
    jsonResponse(res, await this.sorter(text, trusted, doses));
  });

  create = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const userId = requireUserId(req);
    const { mimeType, sizeBytes } = createVoiceNoteSchema.parse(req.body);
    logger.info(`[voiceNote.create] userId=${userId}`);

    const { note, uploadUrl } = await this.service.createDraft(userId, mimeType, sizeBytes);
    jsonResponse(res, { note, uploadUrl }, 201);
  });

  start = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    assertValidId(id, 'voice note ID');
    const userId = requireUserId(req);

    jsonResponse(res, await this.service.startTranscription(userId, id));
  });

  getById = asyncHandler(async (req: Request, res: Response): Promise<void> => {
    const { id } = req.params;
    assertValidId(id, 'voice note ID');
    const userId = requireUserId(req);

    jsonResponse(res, await this.service.get(userId, id));
  });
}
