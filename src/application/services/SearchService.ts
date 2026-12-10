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

/**
 * Read-only free-text search across children, daily logs (notes field only —
 * the structured per-type `data` JSONB isn't indexed here), and documents.
 * No new table: this just runs three scoped ILIKE queries. Mirrors
 * BehaviorInsightsService's direct-Pool style since results are ad-hoc,
 * cross-table shapes rather than a persisted domain entity.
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
    // Um predicado a mais em cada consulta, com o placeholder já ocupado por
    // um valor que casa com tudo quando não há recorte — mais simples que
    // montar três SQLs condicionalmente e errar a numeração dos parâmetros.
    const childFilter = childId ?? null;
    const { careTeamChildIds, restrictedToChildId } = currentScope();
    const grantedChildIds = !restrictedToChildId && careTeamChildIds?.length ? careTeamChildIds : null;

    const params = grantedChildIds
      ? [userId, pattern, RESULTS_PER_CATEGORY, childFilter, grantedChildIds]
      : [userId, pattern, RESULTS_PER_CATEGORY, childFilter];

    const scopeClause = (userCol: string, childCol: string) =>
      grantedChildIds ? `(${userCol} = $1 OR ${childCol} = ANY($5::uuid[]))` : `${userCol} = $1`;

    const [childrenResult, logsResult, documentsResult] = await Promise.all([
      this.pool.query(
        `SELECT id, name
         FROM children
         WHERE ${scopeClause('user_id', 'id')} AND name ILIKE $2 ESCAPE '\\'
           AND ($4::uuid IS NULL OR id = $4)
         ORDER BY name
         LIMIT $3`,
        params,
      ),
      this.pool.query(
        `SELECT dl.id, dl.child_id, c.name AS child_name, dl.log_type, dl.occurred_at, dl.notes
         FROM daily_logs dl
         JOIN children c ON c.id = dl.child_id
         WHERE ${scopeClause('dl.user_id', 'dl.child_id')} AND dl.notes ILIKE $2 ESCAPE '\\'
           AND ($4::uuid IS NULL OR dl.child_id = $4)
         ORDER BY dl.occurred_at DESC
         LIMIT $3`,
        params,
      ),
      this.pool.query(
        `SELECT d.id, d.child_id, c.name AS child_name, d.title, d.created_at
         FROM documents d
         JOIN children c ON c.id = d.child_id
         WHERE ${scopeClause('d.user_id', 'd.child_id')} AND (d.title ILIKE $2 ESCAPE '\\' OR d.description ILIKE $2 ESCAPE '\\')
           AND ($4::uuid IS NULL OR d.child_id = $4)
         ORDER BY d.created_at DESC
         LIMIT $3`,
        params,
      ),
    ]);

    return {
      children: childrenResult.rows.map((row) => ({
        id: row.id as string,
        name: row.name as string,
      })),
      logs: logsResult.rows.map((row) => ({
        id: row.id as string,
        childId: row.child_id as string,
        childName: row.child_name as string,
        logType: row.log_type as string,
        occurredAt: (row.occurred_at as Date).toISOString(),
        notesSnippet: snippet(row.notes as string),
      })),
      documents: documentsResult.rows.map((row) => ({
        id: row.id as string,
        childId: row.child_id as string,
        childName: row.child_name as string,
        title: row.title as string,
        createdAt: (row.created_at as Date).toISOString(),
      })),
    };
  }
}

function snippet(text: string): string {
  if (text.length <= NOTES_SNIPPET_LENGTH) return text;
  return `${text.slice(0, NOTES_SNIPPET_LENGTH).trimEnd()}…`;
}
