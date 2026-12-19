import { Pool } from 'pg';
import { currentScope } from '../../infrastructure/database/requestScope';

export interface SearchChildResult {
  id: string;
  name: string;
}

export interface SearchLogResult {
  id: string;
  childId: string;
  childName: string;
  logType: string;
  occurredAt: string;
  notesSnippet: string;
}

export interface SearchDocumentResult {
  id: string;
  childId: string;
  childName: string;
  title: string;
  createdAt: string;
}

export interface SearchResults {
  children: SearchChildResult[];
  logs: SearchLogResult[];
  documents: SearchDocumentResult[];
}

const RESULTS_PER_CATEGORY = 8;
const NOTES_SNIPPET_LENGTH = 140;

// ILIKE treats %, _, and \ as special — escape them so a caregiver searching
// for a literal "50%" (e.g. "comeu 50% do prato") doesn't get treated as a
// wildcard pattern.
function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (char) => `\\${char}`);
}

interface RawChildRow {
  id: string;
  name: string;
}

interface RawLogRow {
  id: string;
  child_id: string;
  child_name: string;
  log_type: string;
  occurred_at: Date | string;
  notes: string | null;
  data?: Record<string, unknown> | null;
}

interface RawDocumentRow {
  id: string;
  child_id: string;
  child_name: string;
  title: string;
  created_at: Date | string;
}

interface SearchQueryRow {
  children: RawChildRow[];
  logs: RawLogRow[];
  documents: RawDocumentRow[];
}

// Keep this exact expression in sync with idx_daily_logs_data_text_trgm in
// migrations/064_search_trgm_indexes.sql so Postgres can use the GIN index.
const DAILY_LOG_DATA_TEXT_EXPR = `(
  COALESCE(dl.data->>'antecedent', '') || ' ' ||
  COALESCE(dl.data->>'behavior', '') || ' ' ||
  COALESCE(dl.data->>'consequence', '') || ' ' ||
  COALESCE(dl.data->>'location', '') || ' ' ||
  COALESCE(dl.data->>'meal', '')
)`;

const STRUCTURED_SNIPPET_KEYS = ['antecedent', 'behavior', 'consequence', 'location', 'meal'] as const;

/**
 * Read-only free-text search across children, daily logs (notes plus indexed
 * structured text fields in `data`), and documents. Collapsed into a single
 * CTE round-trip so Lambda's DB_POOL_MAX=2 session pooler never gets starved
 * by 3 parallel queries per keystroke. Mirrors BehaviorInsightsService's and
 * ConsolidatedReportService's direct-Pool CTE style.
 */
export class SearchService {
  constructor(private readonly pool: Pool) {}

  /**
   * `childId` recorta a busca a uma única criança. É o que a delegação usa:
   * a busca não tem dimensão de criança nenhuma, então sob delegação ela
   * varria a conta inteira do dono — nomes de crianças, trechos de registros
   * e títulos de documentos de filhos que o cuidador não pode ver.
   */
  async search(userId: string, query: string, childId?: string): Promise<SearchResults> {
    const pattern = `%${escapeLikePattern(query)}%`;
    const childFilter = childId ?? null;
    const { careTeamChildIds, restrictedToChildId } = currentScope();
    const grantedChildIds = !restrictedToChildId && careTeamChildIds?.length ? careTeamChildIds : null;

    const params = grantedChildIds
      ? [userId, pattern, RESULTS_PER_CATEGORY, childFilter, grantedChildIds]
      : [userId, pattern, RESULTS_PER_CATEGORY, childFilter];

    const scopeClause = (userCol: string, childCol: string) =>
      grantedChildIds ? `(${userCol} = $1 OR ${childCol} = ANY($5::uuid[]))` : `${userCol} = $1`;

    const result = await this.pool.query<SearchQueryRow>(
      `WITH matched_children AS (
         SELECT id, name
         FROM children
         WHERE ${scopeClause('user_id', 'id')} AND name ILIKE $2 ESCAPE '\\'
           AND ($4::uuid IS NULL OR id = $4)
         ORDER BY name
         LIMIT $3
       ),
       matched_logs AS (
         SELECT dl.id, dl.child_id, c.name AS child_name, dl.log_type, dl.occurred_at, dl.notes, dl.data
         FROM daily_logs dl
         JOIN children c ON c.id = dl.child_id
         WHERE ${scopeClause('dl.user_id', 'dl.child_id')}
           AND (
             dl.notes ILIKE $2 ESCAPE '\\'
             OR ${DAILY_LOG_DATA_TEXT_EXPR} ILIKE $2 ESCAPE '\\'
           )
           AND ($4::uuid IS NULL OR dl.child_id = $4)
         ORDER BY dl.occurred_at DESC
         LIMIT $3
       ),
       matched_documents AS (
         SELECT d.id, d.child_id, c.name AS child_name, d.title, d.created_at
         FROM documents d
         JOIN children c ON c.id = d.child_id
         WHERE ${scopeClause('d.user_id', 'd.child_id')}
           AND (d.title ILIKE $2 ESCAPE '\\' OR d.description ILIKE $2 ESCAPE '\\')
           AND ($4::uuid IS NULL OR d.child_id = $4)
         ORDER BY d.created_at DESC
         LIMIT $3
       )
       SELECT
         COALESCE(
           (SELECT json_agg(json_build_object('id', id, 'name', name) ORDER BY name) FROM matched_children),
           '[]'::json
         ) AS children,
         COALESCE(
           (SELECT json_agg(json_build_object(
             'id', id,
             'child_id', child_id,
             'child_name', child_name,
             'log_type', log_type,
             'occurred_at', occurred_at,
             'notes', notes,
             'data', data
           ) ORDER BY occurred_at DESC) FROM matched_logs),
           '[]'::json
         ) AS logs,
         COALESCE(
           (SELECT json_agg(json_build_object(
             'id', id,
             'child_id', child_id,
             'child_name', child_name,
             'title', title,
             'created_at', created_at
           ) ORDER BY created_at DESC) FROM matched_documents),
           '[]'::json
         ) AS documents`,
      params,
    );

    const row = result.rows[0];
    return {
      children: (row?.children ?? []).map((item) => ({
        id: item.id,
        name: item.name,
      })),
      logs: (row?.logs ?? []).map((item) => ({
        id: item.id,
        childId: item.child_id,
        childName: item.child_name,
        logType: item.log_type,
        occurredAt: toIsoString(item.occurred_at),
        notesSnippet: buildLogSnippet(item.notes, item.data ?? null),
      })),
      documents: (row?.documents ?? []).map((item) => ({
        id: item.id,
        childId: item.child_id,
        childName: item.child_name,
        title: item.title,
        createdAt: toIsoString(item.created_at),
      })),
    };
  }
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function buildLogSnippet(notes: string | null, data: Record<string, unknown> | null): string {
  if (notes && notes.trim().length > 0) return snippet(notes);
  if (!data || typeof data !== 'object') return '';
  const parts = STRUCTURED_SNIPPET_KEYS
    .map((key) => data[key])
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
  return snippet(parts.join(' · '));
}

function snippet(text: string): string {
  if (text.length <= NOTES_SNIPPET_LENGTH) return text;
  return `${text.slice(0, NOTES_SNIPPET_LENGTH).trimEnd()}…`;
}
