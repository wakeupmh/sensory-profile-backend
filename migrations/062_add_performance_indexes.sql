-- Composite indexes covering hot scoped queries identified in the backend
-- performance audit (ConsolidatedReportService, AppointmentPrepService,
-- SmartFormService, PgDocumentRepository, and medication dose listings).
--
-- All indexes use IF NOT EXISTS and are strictly additive (no destructive drops)
-- so they run safely inside runMigrations()'s per-file transaction.

-- AppointmentPrepService: active goals per child ordered newest first
CREATE INDEX IF NOT EXISTS idx_goals_child_status_created
  ON goals(child_id, status, created_at DESC);

-- PgDocumentRepository.findAllByUser: scoped child documents newest first
CREATE INDEX IF NOT EXISTS idx_documents_user_child_created
  ON documents(user_id, child_id, created_at DESC);

-- SmartFormService.buildSmartPrefill: active learnings per child newest first
CREATE INDEX IF NOT EXISTS idx_learnings_user_child_status_learned
  ON learnings(user_id, child_id, status, learned_at DESC);

-- SmartFormService.prefillFromCompiler: latest assessment per instrument
CREATE INDEX IF NOT EXISTS idx_sensory_assessments_user_child_inst_date
  ON sensory_assessments(user_id, child_id, instrument_id, assessment_date DESC NULLS LAST, created_at DESC);

-- ConsolidatedReportService: scoped appointments within period window
CREATE INDEX IF NOT EXISTS idx_medical_appointments_user_child_occurred
  ON medical_appointments(user_id, child_id, occurred_at DESC);

-- ConsolidatedReportService: active medications per child newest first
CREATE INDEX IF NOT EXISTS idx_medications_user_child_active_created
  ON medications(user_id, child_id, created_at DESC)
  WHERE active = true;

-- ConsolidatedReportService: comorbidities ordered by diagnosis date
CREATE INDEX IF NOT EXISTS idx_comorbidities_user_child_diagnosis_date
  ON comorbidities(user_id, child_id, diagnosis_date DESC NULLS LAST);

-- ConsolidatedReportService: education plans ordered by start date
CREATE INDEX IF NOT EXISTS idx_education_plans_user_child_start_date
  ON education_plans(user_id, child_id, start_date DESC);

-- Medication dose listings scoped by owner and child
CREATE INDEX IF NOT EXISTS idx_medication_doses_user_child_given
  ON medication_doses(user_id, child_id, given_at DESC);
