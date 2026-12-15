/**
 * Editar as respostas de uma avaliação ATEC recalcula o escore a partir das
 * respostas novas. Avaliações de instrumentos descontinuados (Perfil Sensorial 2,
 * M-CHAT-R) continuam legíveis e não são recalculadas nem aceitam respostas novas.
 */
import 'instruments';
import { randomUUID } from 'crypto';
import { v7 as uuidv7 } from 'uuid';
import { AssessmentService } from 'application/services/AssessmentService';
import { PgAssessmentRepository } from 'infrastructure/repositories/PgAssessmentRepository';
import { PgResponseRepository } from 'infrastructure/repositories/PgResponseRepository';
import { ChildService } from 'application/services/ChildService';
import { ExaminerService } from 'application/services/ExaminerService';
import { CaregiverService } from 'application/services/CaregiverService';
import { SectionCommentService } from 'application/services/SectionCommentService';
import { ValidationError } from 'infrastructure/utils/errors/CustomErrors';
import pool from 'infrastructure/database/connection';

const userId = randomUUID();
const service = new AssessmentService(
  new PgAssessmentRepository(),
  new PgResponseRepository(),
  new ChildService(),
  new ExaminerService(),
  new CaregiverService(),
  new SectionCommentService(),
);

// ATEC itens 2001–2077.
const atecItems = (response: string) =>
  Array.from({ length: 77 }, (_, i) => ({ itemId: 2001 + i, response }));

const child = { name: 'Criança teste', birthDate: '2019-05-01' };

afterAll(async () => {
  await pool.query(`DELETE FROM sensory_assessments WHERE user_id = $1`, [userId]);
  await pool.query(`DELETE FROM children WHERE user_id = $1`, [userId]);
  await pool.end();
});

test('PUT com respostas novas recalcula o escore ATEC', async () => {
  const created = await service.createAssessment(
    { instrumentId: 'atec', child, responses: atecItems('1') },
    userId,
  );
  expect((created.getScoresJson() as { total: number }).total).toBe(77);

  const updated = await service.updateAssessment(
    created.getId()!,
    { responses: atecItems('2') },
    userId,
  );
  expect((updated.getScoresJson() as { total: number }).total).toBe(154);
});

test('criar com instrumento descontinuado é rejeitado antes de gravar qualquer coisa', async () => {
  await expect(
    service.createAssessment(
      { instrumentId: 'crianca-3-14', child, responses: atecItems('1') },
      userId,
    ),
  ).rejects.toThrow(ValidationError);
});

test('avaliação de instrumento descontinuado continua legível, sem recálculo', async () => {
  const created = await service.createAssessment(
    { instrumentId: 'atec', child, responses: atecItems('1') },
    userId,
  );
  const legacyId = uuidv7();
  await pool.query(
    `INSERT INTO sensory_assessments
       (id, user_id, child_id, instrument_id, auditory_processing_raw_score, assessment_date)
     VALUES ($1, $2, $3, 'crianca-3-14', 36, now())`,
    [legacyId, userId, created.getChildId()],
  );

  const fetched = await service.getAssessmentById(legacyId, userId);
  expect(fetched?.getInstrumentId()).toBe('crianca-3-14');
  expect(fetched?.getAuditoryProcessingRawScore()).toBe(36);

  const report = await service.generateReport(legacyId, userId);
  expect(report).toMatchObject({ instrumentId: 'crianca-3-14' });

  const metadataOnly = await service.updateAssessment(legacyId, { assessmentDate: new Date('2025-01-01') }, userId);
  expect(metadataOnly?.getAuditoryProcessingRawScore()).toBe(36);

  await expect(
    service.updateAssessment(legacyId, { responses: [{ itemId: 1, response: 'quase sempre' }] }, userId),
  ).rejects.toThrow(ValidationError);
});
