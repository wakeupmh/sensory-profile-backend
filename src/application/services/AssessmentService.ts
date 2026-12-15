import type { PoolClient } from 'pg';
import { Assessment } from '../../domain/entities/Assessment';
import { Response } from '../../domain/entities/Response';
import { AssessmentRepository, AssessmentQueryOptions, PaginatedResult } from '../../domain/repositories/AssessmentRepository';
import { ResponseRepository } from '../../domain/repositories/ResponseRepository';
import {
  AuthorizationError,
  ValidationError
} from '../../infrastructure/utils/errors/CustomErrors';
import { v7 as uuidv7 } from 'uuid';
import pool from '../../infrastructure/database/connection';
import { currentScope } from '../../infrastructure/database/requestScope';
import { ChildService } from './ChildService';
import { ExaminerService } from './ExaminerService';
import { CaregiverService } from './CaregiverService';
import { SectionCommentService } from './SectionCommentService';
import logger from '../../infrastructure/utils/logger';
import { getInstrument } from '../../instruments/index';
import { assertChildOwned, resolveChildOwner } from './childAccess';

// The nine raw-score columns predate the instrument registry (they were the
// Perfil Sensorial 2 section totals). Instruments that do not use them persist
// zeros so the INSERT still satisfies the schema; their scores live in scores_json.
const ZERO_RAW_SCORES = {
  auditoryProcessing: 0,
  visualProcessing: 0,
  tactileProcessing: 0,
  movementProcessing: 0,
  bodyPositionProcessing: 0,
  oralSensitivityProcessing: 0,
  behavioralResponses: 0,
  socialEmotionalResponses: 0,
  attentionResponses: 0,
} as const;

type Answers = Array<{ itemId: number; response: string }>;

// Assessments whose instrument is no longer registered (removed licensed
// instruments) are kept as stored: readable and deletable, never re-scored.
const REMOVED_INSTRUMENT_MESSAGE = (id: string) =>
  `Instrumento "${id}" foi descontinuado: a avaliação pode ser consultada, mas não recebe novas respostas`;

function assertDelegatedChildScope(childId: string | undefined): void {
  const { restrictedToChildId } = currentScope();
  if (!restrictedToChildId) return;
  if (!childId || childId !== restrictedToChildId) {
    throw new AuthorizationError('O acesso delegado não cobre esta criança');
  }
}

export class AssessmentService {
  constructor(
    private assessmentRepository: AssessmentRepository,
    private responseRepository: ResponseRepository,
    private childService: ChildService,
    private examinerService: ExaminerService,
    private caregiverService: CaregiverService,
    private sectionCommentService: SectionCommentService
  ) {}

  private async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getAllAssessments(userId: string, options?: AssessmentQueryOptions): Promise<PaginatedResult<Assessment>> {
    logger.info(`[AssessmentService] Getting all assessments for user ${userId}`);
    const targetUserId =
      options?.childId && currentScope().careTeamChildIds?.includes(options.childId)
        ? await resolveChildOwner(pool, options.childId, userId)
        : userId;
    const result = await this.assessmentRepository.findAll(targetUserId, options);
    logger.info(`[AssessmentService] Retrieved ${result.data.length} of ${result.total} assessments for user ${userId}`);
    return result;
  }

  async getAssessmentById(id: string, userId: string): Promise<Assessment | null> {
    logger.info(`[AssessmentService] Getting assessment with id ${id} for user ${userId}`);
    
    const assessment = await this.assessmentRepository.findById(id, userId);
    if (!assessment) {
      logger.warn(`[AssessmentService] Assessment with id ${id} not found for user ${userId}`);
      return null;
    }

    logger.info(`[AssessmentService] Retrieved assessment with id ${id} for user ${userId}`);
    return assessment;
  }

  async getAssessmentWithResponses(id: string, userId: string): Promise<{ assessment: Assessment | null, responses: Response[] }> {
    logger.info(`[AssessmentService] Getting assessment with responses for id ${id} and user ${userId}`);
    const assessment = await this.assessmentRepository.findById(id, userId);
    
    if (!assessment) {
      logger.warn(`[AssessmentService] Assessment with id ${id} not found for user ${userId}`);
      return { assessment: null, responses: [] };
    }
    
    logger.debug(`[AssessmentService] Assessment found, retrieving responses for assessment ${id}`);
    const responses = await this.responseRepository.findByAssessmentId(id, userId);
    logger.info(`[AssessmentService] Retrieved assessment with id ${id} and ${responses.length} responses for user ${userId}`);
    
    return { assessment, responses };
  }

  async createAssessment(assessmentData: {
    instrumentId: string;
    child: {
      id?: string;
      name: string;
      birthDate: string;
      gender?: string;
      nationalIdentity?: string;
      otherInfo?: string;
    };
    examiner?: {
      name: string;
      profession: string;
      contact?: string;
    };
    caregiver?: {
      name: string;
      relationship: string;
      contact?: string;
    };
    responses: Answers;
    sectionComments?: Array<{ section: string, comments: string }>;
  }, userId: string): Promise<Assessment> {
    logger.info(`[AssessmentService] Creating new assessment for user ${userId}`);
    // Checked before any write: a removed or unknown instrument must not leave a child behind.
    const instrument = getInstrument(assessmentData.instrumentId);
    if (!instrument) {
      throw new ValidationError(`Instrumento "${assessmentData.instrumentId}" não é suportado`);
    }
    assertDelegatedChildScope(assessmentData.child.id);

    let childId: string;
    let ownerUserId = userId;
    if (assessmentData.child.id) {
      logger.debug(`[AssessmentService] Validating child ownership id=${assessmentData.child.id} for user ${userId}`);
      ownerUserId = await resolveChildOwner(pool, assessmentData.child.id, userId);
      childId = assessmentData.child.id;
      logger.debug(`[AssessmentService] Child id validated: ${childId}`);
    } else {
      logger.debug(`[AssessmentService] Finding or creating child for user ${userId}`);
      childId = await this.childService.findOrCreateChild(assessmentData.child, userId);
      logger.debug(`[AssessmentService] Child id: ${childId} for user ${userId}`);
    }
      
      // Create assessment
      const assessmentId = uuidv7();
      logger.debug(`[AssessmentService] Generated assessment id: ${assessmentId}`);

    // Wrap all writes (examiner, caregiver, assessment, responses, comments) in a single transaction
    const savedAssessment = await this.withTransaction(async (client) => {
      let examinerId = null;
      if (assessmentData.examiner) {
        examinerId = await this.examinerService.createExaminer(assessmentData.examiner, ownerUserId, client);
        logger.debug(`[AssessmentService] Examiner id: ${examinerId}`);
      }

      let caregiverId = null;
      if (assessmentData.caregiver) {
        caregiverId = await this.caregiverService.createCaregiver(assessmentData.caregiver, ownerUserId, client);
        logger.debug(`[AssessmentService] Caregiver id: ${caregiverId}`);
      }

      const scoringResult = instrument.scoringStrategy(
        new Map(assessmentData.responses.map(r => [r.itemId, r.response])),
        instrument,
      );
      const raw = ZERO_RAW_SCORES;
      const assessment = new Assessment(
        childId,
        examinerId,
        caregiverId,
        new Date(),
        raw.auditoryProcessing,
        raw.visualProcessing,
        raw.tactileProcessing,
        raw.movementProcessing,
        raw.bodyPositionProcessing,
        raw.oralSensitivityProcessing,
        raw.behavioralResponses,
        raw.socialEmotionalResponses,
        raw.attentionResponses,
        assessmentId,
        undefined,
        undefined,
        assessmentData.instrumentId
      );
      assessment.setScoresJson(scoringResult.scores_json);

      logger.debug(`[AssessmentService] Saving assessment ${assessmentId} for user ${ownerUserId}`);
      const created = await this.assessmentRepository.save(assessment, ownerUserId, client);
      logger.info(`[AssessmentService] Assessment ${created.getId()} saved successfully for user ${ownerUserId}`);

      // Save responses
      logger.debug(`[AssessmentService] Creating ${assessmentData.responses.length} responses for assessment ${created.getId()}`);
      const responseEntities = assessmentData.responses.map(
        r => new Response(created.getId()!, r.itemId, r.response, uuidv7())
      );

      await this.responseRepository.saveMany(responseEntities, ownerUserId, client);
      logger.debug(`[AssessmentService] Responses saved for assessment ${created.getId()}`);

      // Save section comments if provided
      if (assessmentData.sectionComments && assessmentData.sectionComments.length > 0) {
        logger.debug(`[AssessmentService] Saving ${assessmentData.sectionComments.length} section comments for assessment ${created.getId()}`);
        await this.sectionCommentService.saveSectionComments(created.getId()!, assessmentData.sectionComments, client);
        logger.debug(`[AssessmentService] Section comments saved for assessment ${created.getId()}`);
      }

      return created;
    });

    logger.info(`[AssessmentService] Assessment creation completed successfully for id ${savedAssessment.getId()}`);
    return savedAssessment;
  }

  async updateAssessment(id: string, assessmentData: {
    instrumentId?: string;
    child?: {
      id?: string;
      name: string;
      birthDate: string;
      gender?: string;
      nationalIdentity?: string;
      otherInfo?: string;
    };
    examiner?: {
      name: string;
      profession: string;
      contact?: string;
    };
    caregiver?: {
      name: string;
      relationship: string;
      contact?: string;
    };
    childId?: string;
    examinerId?: string | null;
    caregiverId?: string | null;
    assessmentDate?: Date;
    responses?: Answers;
    sectionComments?: Array<{ section: string, comments: string }>;
  }, userId: string): Promise<Assessment | null> {
    logger.info(`[AssessmentService] Updating assessment with id ${id} for user ${userId}`);
    const existingAssessment = await this.assessmentRepository.findById(id, userId);

    if (!existingAssessment) {
      logger.warn(`[AssessmentService] Assessment with id ${id} not found for user ${userId}`);
      return null;
    }

    logger.debug(`[AssessmentService] Assessment found, processing update data`);

    // Checked before any write, so a rejected update leaves no child or examiner changes behind.
    const updatedInstrumentId = assessmentData.instrumentId ?? existingAssessment.getInstrumentId();
    const updatedInstrument = getInstrument(updatedInstrumentId);
    if (!updatedInstrument) {
      if (assessmentData.instrumentId !== undefined) {
        throw new ValidationError(`Instrumento "${assessmentData.instrumentId}" não é suportado`);
      }
      if (assessmentData.responses !== undefined) {
        throw new ValidationError(REMOVED_INSTRUMENT_MESSAGE(updatedInstrumentId));
      }
    }

    // Update child data if provided
    let childId = existingAssessment.getChildId();
    if (assessmentData.child) {
      assertDelegatedChildScope(assessmentData.child.id);
      if (assessmentData.child.id) {
        logger.debug(`[AssessmentService] Validating child ownership id=${assessmentData.child.id} for user ${userId}`);
        await assertChildOwned(pool, assessmentData.child.id, userId);
        childId = assessmentData.child.id;
        logger.debug(`[AssessmentService] Updated child id (direct): ${childId}`);
      } else {
        logger.debug(`[AssessmentService] Updating child data for assessment ${id}`);
        childId = await this.childService.findOrCreateChild(assessmentData.child, userId);
        logger.debug(`[AssessmentService] Updated child id: ${childId}`);
      }
    }

    // Wrap all writes in a single transaction
    return this.withTransaction(async (client) => {
      // Update examiner if provided
      let examinerId = existingAssessment.getExaminerId();
      if (assessmentData.examiner) {
        logger.debug(`[AssessmentService] Updating examiner data for assessment ${id}`);
        examinerId = await this.examinerService.createExaminer(assessmentData.examiner, userId, client);
        logger.debug(`[AssessmentService] Updated examiner id: ${examinerId}`);
      }

      // Update caregiver if provided
      let caregiverId = existingAssessment.getCaregiverId();
      if (assessmentData.caregiver) {
        logger.debug(`[AssessmentService] Updating caregiver data for assessment ${id}`);
        caregiverId = await this.caregiverService.createCaregiver(assessmentData.caregiver, userId, client);
        logger.debug(`[AssessmentService] Updated caregiver id: ${caregiverId}`);
      }

      logger.debug(`[AssessmentService] Creating updated assessment object for id ${id}`);
      const updatedAssessment = new Assessment(
        childId,
        examinerId,
        caregiverId,
        assessmentData.assessmentDate || existingAssessment.getAssessmentDate(),
        existingAssessment.getAuditoryProcessingRawScore(),
        existingAssessment.getVisualProcessingRawScore(),
        existingAssessment.getTactileProcessingRawScore(),
        existingAssessment.getMovementProcessingRawScore(),
        existingAssessment.getBodyPositionProcessingRawScore(),
        existingAssessment.getOralSensitivityProcessingRawScore(),
        existingAssessment.getBehavioralResponsesRawScore(),
        existingAssessment.getSocialEmotionalResponsesRawScore(),
        existingAssessment.getAttentionResponsesRawScore(),
        existingAssessment.getId(),
        existingAssessment.getCreatedAt(),
        existingAssessment.getUpdatedAt(),
        assessmentData.instrumentId ?? existingAssessment.getInstrumentId()
      );

      if (updatedInstrument) {
        // Re-compute scores from the incoming or existing responses.
        const responsesToScore = assessmentData.responses && assessmentData.responses.length > 0
          ? assessmentData.responses
          : await this.responseRepository.findByAssessmentId(id, userId).then(rs => rs.map(r => ({ itemId: r.getItemId(), response: r.getResponse() })));

        const responsesMap = new Map<number, string>(
          responsesToScore.map(r => [r.itemId, r.response])
        );
        const scoringResult = updatedInstrument.scoringStrategy(responsesMap, updatedInstrument);
        logger.debug(`[AssessmentService] New instrument re-scoring complete for ${updatedInstrumentId}`);
        updatedAssessment.setScoresJson(scoringResult.scores_json);
      }

      // Respostas enviadas (inclusive `[]`) substituem as gravadas, junto com as pontuações.
      if (assessmentData.responses !== undefined) {
        logger.debug(`[AssessmentService] Replacing ${assessmentData.responses.length} responses for assessment ${id}`);
        const responseEntities = assessmentData.responses.map(
          r => new Response(id, r.itemId, r.response, uuidv7())
        );
        await this.responseRepository.replaceByAssessmentId(id, responseEntities, userId, client);
        logger.debug(`[AssessmentService] Replaced responses for assessment ${id}`);
      }

      // If section comments are provided, delete existing and insert new
      if (assessmentData.sectionComments && assessmentData.sectionComments.length > 0) {
        logger.debug(`[AssessmentService] Updating section comments for assessment ${id}`);
        await this.sectionCommentService.deleteByAssessmentId(id, client, userId);
        await this.sectionCommentService.saveSectionComments(id, assessmentData.sectionComments, client);
        logger.debug(`[AssessmentService] Updated section comments for assessment ${id}`);
      }

      logger.debug(`[AssessmentService] Saving updated assessment ${id}`);
      const result = await this.assessmentRepository.update(updatedAssessment, userId, client);
      logger.info(`[AssessmentService] Assessment ${id} updated successfully for user ${userId}`);
      return result;
    });
  }

  async deleteAssessment(id: string, userId: string): Promise<boolean> {
    logger.info(`[AssessmentService] Deleting assessment with id ${id} for user ${userId}`);
    const assessment = await this.assessmentRepository.findById(id, userId);

    if (!assessment) {
      logger.warn(`[AssessmentService] Assessment with id ${id} not found for user ${userId}, cannot delete`);
      return false;
    }

    // Check for linked follow-up assessments (cascade would silently delete them)
    const linkedResult = await pool.query(
      'SELECT id FROM sensory_assessments WHERE parent_assessment_id = $1 AND user_id = $2',
      [id, userId]
    );
    if (linkedResult.rows.length > 0) {
      throw new ValidationError('Esta avaliação possui entrevista(s) de acompanhamento vinculada(s). Exclua-as primeiro.');
    }

    // Wrap deletes in a single transaction
    await this.withTransaction(async (client) => {
      // Delete section comments first
      logger.debug(`[AssessmentService] Deleting section comments for assessment ${id}`);
      await this.sectionCommentService.deleteByAssessmentId(id, client, userId);

      // Delete responses (due to foreign key constraints)
      logger.debug(`[AssessmentService] Deleting responses for assessment ${id}`);
      await this.responseRepository.deleteByAssessmentId(id, userId, client);

      // Then delete the assessment
      logger.debug(`[AssessmentService] Deleting assessment ${id}`);
      await this.assessmentRepository.delete(id, userId, client);
    });

    logger.info(`[AssessmentService] Assessment ${id} deleted successfully for user ${userId}`);
    return true;
  }

  async generateReport(id: string, userId: string): Promise<any> {
    logger.info(`[AssessmentService] Generating report for assessment with id ${id} for user ${userId}`);
    const { assessment, responses } = await this.getAssessmentWithResponses(id, userId);

    if (!assessment) {
      logger.warn(`[AssessmentService] Assessment with id ${id} not found for user ${userId}, cannot generate report`);
      return null;
    }

    logger.debug(`[AssessmentService] Creating report for assessment ${id}`);

    const reportInstrumentId = assessment.getInstrumentId();
    const reportInstrument = getInstrument(reportInstrumentId);
    let report: Record<string, unknown>;
    if (!reportInstrument) {
      // Removed instrument: report the stored raw columns as they were saved, without re-scoring.
      report = {
        assessmentId: assessment.getId(),
        instrumentId: reportInstrumentId,
        childId: assessment.getChildId(),
        date: assessment.getAssessmentDate(),
        scores: {
          auditoryProcessing: assessment.getAuditoryProcessingRawScore(),
          visualProcessing: assessment.getVisualProcessingRawScore(),
          tactileProcessing: assessment.getTactileProcessingRawScore(),
          movementProcessing: assessment.getMovementProcessingRawScore(),
          bodyPositionProcessing: assessment.getBodyPositionProcessingRawScore(),
          oralSensitivityProcessing: assessment.getOralSensitivityProcessingRawScore(),
          behavioralResponses: assessment.getBehavioralResponsesRawScore(),
          socialEmotionalResponses: assessment.getSocialEmotionalResponsesRawScore(),
          attentionResponses: assessment.getAttentionResponsesRawScore()
        },
        responseCount: responses.length
      };
    } else {
      // New instrument report shape — scores come from scores_json.
      report = {
        assessmentId: assessment.getId(),
        instrumentId: reportInstrumentId,
        childId: assessment.getChildId(),
        date: assessment.getAssessmentDate(),
        scores: assessment.getScoresJson(),
        responses: responses.map(r => ({ itemId: r.getItemId(), response: r.getResponse() })),
        responseCount: responses.length
      };
    }

    logger.info(`[AssessmentService] Report generated successfully for assessment ${id}`);
    return report;
  }
}
