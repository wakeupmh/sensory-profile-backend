import { Pool } from 'pg';

/**
 * Consultas simultâneas por vez durante a exportação. Abaixo do `max: 10` do
 * pool de propósito, para sobrar conexão para as requisições normais enquanto
 * uma exportação roda.
 */
const CHILD_QUERY_CONCURRENCY = 5;
import { randomUUID } from 'crypto';
import { NotFoundError } from '../../infrastructure/utils/errors/CustomErrors';
import { S3StorageService, DOWNLOAD_URL_TTL_SECONDS } from '../../infrastructure/storage/S3StorageService';

export interface DataExportResult {
  downloadUrl: string;
  expiresAt: string;
}

/**
 * LGPD Art. 18 §1 (portabilidade) — hands the data subject a full dump of
 * everything the app holds about them (or about one specific child), as a
 * JSON file. Read-only, raw `SELECT *` per table rather than a curated
 * shape: completeness matters more than presentation here, and it avoids
 * this file silently going stale as columns are added elsewhere.
 *
 * The file is generated in memory, uploaded to S3 under a private
 * `exports/` prefix, and handed back as a short-lived presigned URL — the
 * same pattern documents already use, just server-generated instead of
 * client-uploaded. Nothing is left around longer than necessary: the
 * object still needs an S3 lifecycle rule to expire old exports (see
 * README), since this service only writes, it doesn't schedule cleanup.
 */
/**
 * Every table tied to one child, keyed by the name it gets in the exported
 * JSON. All of them take exactly `[userId, childId]`, which is what lets
 * this be a flat name→SQL record instead of a positional array.
 *
 * That shape is deliberate: the previous version destructured an 18-element
 * `Promise.all` into 18 names and then rebuilt an object from them, so
 * inserting a query in the middle without inserting its name at the same
 * index would have silently relabelled every table below it — shipping one
 * table's rows under another table's name, in a document whose entire
 * purpose is to tell someone accurately what is held about them. Here the
 * name and its query are the same line and cannot drift apart.
 */
/**
 * `author_user_id` (migration 036): a maioria das tabelas abaixo faz `SELECT
 * *`, então a coluna já sai no export sem precisar mexer em nada — é
 * exatamente o "não fica frágil quando um campo novo aparece" que o
 * comentário no topo do arquivo promete. Fica como `sub` cru de propósito,
 * sem tentar virar nome/rótulo: não há credencial de service-role do
 * Supabase neste backend para resolver um id em pessoa (ver comentário do
 * topo do arquivo), e o mesmo padrão já existe hoje em `accessLogs.actorUserId`
 * e `professionalNotes.authorUserId` logo abaixo — um `sub` que o
 * responsável não sabe decifrar sozinho ainda é mais informação do que
 * "escrito por outra pessoa" apagaria: se dois profissionais diferentes
 * escreveram no mesmo período, o id é o que permite ao responsável perceber
 * isso ao comparar linhas, uma distinção que um booleano jogaria fora. A
 * única exceção é `dailyReports`, que já lista colunas à mão (para excluir
 * chaves de S3) e por isso precisa da coluna adicionada explicitamente.
 */
export const CHILD_LINKED_QUERIES = {
  assessments: `SELECT * FROM sensory_assessments WHERE user_id = $1 AND child_id = $2 ORDER BY assessment_date`,
  // As respostas item a item são o dado clínico central da avaliação — sem
  // elas a exportação teria o cabeçalho e não o conteúdo.
  assessmentResponses: `SELECT sr.* FROM sensory_responses sr JOIN sensory_assessments sa ON sa.id = sr.assessment_id
     WHERE sa.user_id = $1 AND sa.child_id = $2 ORDER BY sr.created_at`,
  assessmentSectionComments: `SELECT sc.* FROM section_comments sc JOIN sensory_assessments sa ON sa.id = sc.assessment_id
     WHERE sa.user_id = $1 AND sa.child_id = $2 ORDER BY sc.created_at`,
  dailyLogs: `SELECT * FROM daily_logs WHERE user_id = $1 AND child_id = $2 ORDER BY occurred_at`,
  // As chaves de S3 (áudio/transcrição) ficam de fora: são referências
  // internas de armazenamento, não conteúdo do titular, e não abrem nada
  // sem uma URL assinada.
  dailyReports: `SELECT id, child_id, report_date, status, transcript, structured, error, author_user_id, created_at, updated_at
     FROM daily_reports WHERE user_id = $1 AND child_id = $2 ORDER BY report_date`,
  logAttachments: `SELECT la.* FROM log_attachments la JOIN daily_logs dl ON dl.id = la.log_id
     WHERE dl.user_id = $1 AND dl.child_id = $2 ORDER BY la.created_at`,
  therapySessions: `SELECT * FROM therapy_sessions WHERE user_id = $1 AND child_id = $2 ORDER BY occurred_at`,
  therapists: `SELECT DISTINCT t.* FROM therapists t JOIN therapy_sessions ts ON ts.therapist_id = t.id
     WHERE t.user_id = $1 AND ts.child_id = $2`,
  medications: `SELECT * FROM medications WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  comorbidities: `SELECT * FROM comorbidities WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  medicalAppointments: `SELECT * FROM medical_appointments WHERE user_id = $1 AND child_id = $2 ORDER BY occurred_at`,
  appointmentQuestions: `SELECT * FROM appointment_questions WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  developmentalMilestones: `SELECT * FROM developmental_milestones WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  communicationLogs: `SELECT * FROM communication_logs WHERE user_id = $1 AND child_id = $2 ORDER BY occurred_at`,
  educationPlans: `SELECT * FROM education_plans WHERE user_id = $1 AND child_id = $2 ORDER BY start_date`,
  schoolCommunications: `SELECT * FROM school_communications WHERE user_id = $1 AND child_id = $2 ORDER BY occurred_at`,
  goals: `SELECT * FROM goals WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  goalProgressEntries: `SELECT gpe.* FROM goal_progress_entries gpe JOIN goals g ON g.id = gpe.goal_id
     WHERE g.user_id = $1 AND g.child_id = $2 ORDER BY gpe.created_at`,
  goalComments: `SELECT gc.* FROM goal_comments gc JOIN goals g ON g.id = gc.goal_id
     WHERE g.user_id = $1 AND g.child_id = $2 ORDER BY gc.created_at`,
  learnings: `SELECT * FROM learnings WHERE user_id = $1 AND child_id = $2 ORDER BY learned_at`,
  smartFormSubmissions: `SELECT * FROM smart_form_submissions WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  documents: `SELECT * FROM documents WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  aiSummaries: `SELECT * FROM ai_summaries WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  professionalNotes: `SELECT * FROM professional_notes WHERE author_user_id = $1 AND child_id = $2 ORDER BY created_at`,
  accessLogs: `SELECT * FROM access_logs WHERE actor_user_id = $1 AND child_id = $2 ORDER BY created_at`,
  reminders: `SELECT * FROM reminders WHERE user_id = $1 AND child_id = $2 ORDER BY due_at`,
  // Omit raw bearer `token` from exported report_shares rows (S7)
  aboutPage: `SELECT * FROM child_about_pages WHERE user_id = $1 AND child_id = $2`,
  // "Passar o turno": o resumo e o recado de cada troca. `author_name` é o
  // nome que a pessoa tinha na equipe; sai junto com o registro.
  careHandoffs: `SELECT * FROM care_handoffs WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  // "Garrafa do turno": o que foi por link e o que voltou, sem o hash do token.
  handoffBottles: `SELECT id, user_id, child_id, handoff_id, author_user_id, recipient_label, lines, note, reply,
            replied_at, seen_at, expires_at, created_at
     FROM handoff_bottles WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  // "Dei agora": cada dose dada, com a hora.
  medicationDoses: `SELECT * FROM medication_doses WHERE user_id = $1 AND child_id = $2 ORDER BY given_at`,
  // "Negativas do plano": cada uma com o protocolo, o motivo e o estado do recurso.
  insuranceDenials: `SELECT * FROM insurance_denials WHERE user_id = $1 AND child_id = $2 ORDER BY denied_on`,
  // "Pedir a outra pessoa": sem o hash do token.
  smartFormParts: `SELECT id, user_id, child_id, submission_id, author_user_id, recipient_label, questions, answers,
            answered_at, expires_at, created_at
     FROM smart_form_parts WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  // Sem o `token` bruto, como em reportShares.
  aboutShares: `SELECT id, user_id, child_id, expires_at, created_at
     FROM about_shares WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  reportShares: `SELECT id, user_id, child_id, period_days, expires_at, created_at
     FROM report_shares WHERE user_id = $1 AND child_id = $2 ORDER BY created_at`,
  childShares: `SELECT id, child_id, professional_id, granted_by_user_id, scopes, created_at, updated_at
     FROM child_shares WHERE granted_by_user_id = $1 AND child_id = $2 ORDER BY created_at`,
  careTeamMembers: `SELECT id, child_id, member_user_id, member_name, role, granted_by_user_id, invitation_expires_at, accepted_at, revoked_at, created_at, updated_at
     FROM care_team_members WHERE granted_by_user_id = $1 AND child_id = $2 ORDER BY created_at`,
} as const;

/** Tabelas do usuário que não pendem de nenhuma criança. Todas usam `[userId]`. */
export const ACCOUNT_LEVEL_QUERIES = {
  userProfile: `SELECT * FROM user_profiles WHERE user_id = $1`,
  // Registro do consentimento (LGPD art. 11/14): o titular tem direito de ver quando e o quê aceitou.
  consents: `SELECT version, accepted_at FROM consents WHERE user_id = $1 ORDER BY accepted_at`,
  anamneses: `SELECT * FROM anamneses WHERE user_id = $1 ORDER BY created_at`,
  professionals: `SELECT id, owner_user_id, name, email, profession, invitation_expires_at, accepted_user_id, accepted_at, created_at, updated_at
     FROM professionals WHERE owner_user_id = $1 ORDER BY created_at`,
  formDrafts: `SELECT * FROM form_drafts WHERE user_id = $1 ORDER BY updated_at`,
  reminderNotifications: `SELECT * FROM reminder_notifications WHERE user_id = $1 ORDER BY sent_at`,
  caregiverSharesGranted: `SELECT id, child_id, owner_user_id, caregiver_name, caregiver_user_id, invitation_expires_at, accepted_at, created_at, updated_at
     FROM caregiver_shares WHERE owner_user_id = $1 ORDER BY created_at`,
  caregiverSharesReceived: `SELECT id, child_id, owner_user_id, caregiver_name, caregiver_user_id, invitation_expires_at, accepted_at, created_at, updated_at
     FROM caregiver_shares WHERE caregiver_user_id = $1 ORDER BY created_at`,
  careTeamMemberships: `SELECT id, child_id, member_user_id, member_name, role, granted_by_user_id, accepted_at, revoked_at, created_at, updated_at
     FROM care_team_members WHERE member_user_id = $1 ORDER BY created_at`,
  clinicsCreated: `SELECT * FROM clinics WHERE created_by_user_id = $1 ORDER BY created_at`,
  clinicMemberships: `SELECT id, clinic_id, member_user_id, member_name, role, invited_by_user_id, accepted_at, revoked_at, created_at, updated_at
     FROM clinic_members WHERE member_user_id = $1 ORDER BY created_at`,
  clinicInvitesSent: `SELECT id, clinic_id, member_user_id, member_name, role, invited_by_user_id, invitation_expires_at, accepted_at, revoked_at, created_at, updated_at
     FROM clinic_members WHERE invited_by_user_id = $1 ORDER BY created_at`,
  // Contatos e inscrições que não têm child_id — sem isto a exportação
  // "completa" omitiria terapeutas sem sessão registrada, por exemplo.
  therapists: `SELECT * FROM therapists WHERE user_id = $1 ORDER BY created_at`,
  examiners: `SELECT * FROM examiners WHERE user_id = $1`,
  caregivers: `SELECT * FROM caregivers WHERE user_id = $1`,
  pushSubscriptions: `SELECT * FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at`,
  // "Obrigado" que o titular deu a notas de metas (sem o autor da nota: só o id e a data).
  goalCommentThanks: `SELECT comment_id, created_at FROM goal_comment_thanks WHERE user_id = $1 ORDER BY created_at`,
  // "Já vi" das pequenas vitórias: é de quem olha, em qualquer criança que
  // enxergue (também a de outra família, como cuidador delegado).
  momentSeen: `SELECT child_id, moment_key, seen_at FROM moment_seen WHERE user_id = $1 ORDER BY seen_at`,
  // Check-ins do próprio cuidador: privados, mas são dados do titular.
  caregiverCheckins: `SELECT id, level, note, created_at FROM caregiver_checkins WHERE user_id = $1 ORDER BY created_at`,
  // "Garrafa ao mar": os momentos que o titular guardou para si.
  carerBottles: `SELECT id, body, opened_at, created_at FROM carer_bottles WHERE user_id = $1 ORDER BY created_at`,
  // Ditados avulsos ainda não expirados. As chaves de S3 ficam de fora pelo
  // mesmo motivo do relato do dia: referência interna, não conteúdo do titular.
  voiceNotes: `SELECT id, status, transcript, error, created_at, updated_at
     FROM voice_notes WHERE user_id = $1 ORDER BY created_at`,
  // Modelos de formulários inteligentes do titular (chaves de S3 omitidas).
  smartFormTemplates: `SELECT id, title, source_filename, source_mime, page_count, parsed_pages_count, schema_json, has_acroform, status, error_message, created_at, updated_at
     FROM smart_form_templates WHERE user_id = $1 ORDER BY created_at`,
} as const;

export class DataExportService {
  constructor(
    private readonly pool: Pool,
    private readonly storage: S3StorageService,
  ) {}

  async exportChild(userId: string, childId: string): Promise<DataExportResult> {
    const childResult = await this.pool.query(`SELECT * FROM children WHERE id = $1 AND user_id = $2`, [childId, userId]);
    if (childResult.rows.length === 0) {
      throw new NotFoundError('Criança', childId);
    }

    const data = {
      exportedAt: new Date().toISOString(),
      scope: 'child' as const,
      child: childResult.rows[0],
      ...(await this.gatherChildLinkedTables(userId, childId)),
    };

    return this.upload(userId, `child-${childId}`, data);
  }

  async exportAccount(userId: string): Promise<DataExportResult> {
    const childrenResult = await this.pool.query(`SELECT * FROM children WHERE user_id = $1 ORDER BY created_at`, [userId]);

    // Uma criança por vez, e cada criança em lotes (ver
    // gatherChildLinkedTables). Uma exportação não é sensível a latência —
    // ninguém está olhando um spinner — mas ela divide o pool com todo o
    // resto do serviço, e é isso que o ritmo protege.
    const children = [];
    for (const child of childrenResult.rows) {
      children.push({ child, ...(await this.gatherChildLinkedTables(userId, child.id as string)) });
    }

    const entries = Object.entries(ACCOUNT_LEVEL_QUERIES);
    const results: Array<{ rows: unknown[] }> = [];
    for (let i = 0; i < entries.length; i += CHILD_QUERY_CONCURRENCY) {
      const batch = entries.slice(i, i + CHILD_QUERY_CONCURRENCY);
      results.push(...(await Promise.all(batch.map(([, sql]) => this.pool.query(sql, [userId])))));
    }
    const accountLevel = Object.fromEntries(entries.map(([name], i) => [name, results[i].rows]));

    const data = {
      exportedAt: new Date().toISOString(),
      scope: 'account' as const,
      ...accountLevel,
      // user_profiles has at most one row per user; unwrap it so the export
      // doesn't hand someone a one-element array to puzzle over.
      userProfile: (accountLevel.userProfile as unknown[])[0] ?? null,
      children,
    };

    return this.upload(userId, 'account', data);
  }

  private async gatherChildLinkedTables(userId: string, childId: string) {
    const entries = Object.entries(CHILD_LINKED_QUERIES);
    const rows: unknown[][] = [];
    // Em lotes, não tudo de uma vez. São 24 consultas e o pool tem 10
    // conexões: um `Promise.all` sobre todas prendia as 10 e enfileirava o
    // resto, e como `connectionTimeoutMillis` conta espera na fila, uma
    // exportação fazia requisições alheias **falharem**, não só demorarem.
    // (O comentário em `exportAccount` dizia que percorrer as crianças em
    // série evitava isso — evitava só a multiplicação por criança; o leque
    // por criança já estourava o pool sozinho.)
    for (let i = 0; i < entries.length; i += CHILD_QUERY_CONCURRENCY) {
      const batch = entries.slice(i, i + CHILD_QUERY_CONCURRENCY);
      const results = await Promise.all(batch.map(([, sql]) => this.pool.query(sql, [userId, childId])));
      rows.push(...results.map((r) => r.rows));
    }
    return Object.fromEntries(entries.map(([name], i) => [name, rows[i]])) as Record<
      keyof typeof CHILD_LINKED_QUERIES,
      unknown[]
    >;
  }

  private async upload(userId: string, label: string, data: unknown): Promise<DataExportResult> {
    const key = `exports/${userId}/${label}-${Date.now()}-${randomUUID()}.json`;
    // Sem indentação: o arquivo é lido por máquina, e o `null, 2` custava
    // 21% de bytes a mais (medido sobre uma conta pesada: 7,7 MB contra
    // 6,1 MB) e um quinto a mais de tempo de event loop bloqueado.
    const body = JSON.stringify(data);
    await this.storage.putObject(key, body, 'application/json');
    const downloadUrl = await this.storage.getDownloadUrl(key);
    const expiresAt = new Date(Date.now() + DOWNLOAD_URL_TTL_SECONDS * 1000).toISOString();
    return { downloadUrl, expiresAt };
  }
}
