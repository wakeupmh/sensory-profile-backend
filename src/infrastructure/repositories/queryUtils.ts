import { currentScope } from '../database/requestScope';

/**
 * Tabelas que têm coluna `child_id` e portanto podem — e devem — ser
 * restringidas quando a requisição chega por delegação. Lista explícita, e
 * não uma checagem em tempo de execução, para que uma tabela nova exija uma
 * decisão consciente; `delegationScopeCoverage.int.test.ts` compara esta
 * lista com o schema vivo e falha se alguma tabela com `child_id` ficar de
 * fora, do mesmo jeito que o teste de cobertura da eliminação faz.
 */
export const CHILD_SCOPED_TABLES = new Set([
  'about_shares',
  'access_logs',
  'ai_summaries',
  'appointment_questions',
  'caregiver_shares',
  'child_about_pages',
  'care_handoffs',
  'child_shares',
  'communication_logs',
  'comorbidities',
  'daily_logs',
  'daily_reports',
  'developmental_milestones',
  'documents',
  'education_plans',
  'goals',
  'handoff_bottles',
  'insurance_denials',
  'learnings',
  'medical_appointments',
  'medications',
  'medication_doses',
  'professional_notes',
  'reminders',
  'report_shares',
  'school_communications',
  'sensory_assessments',
  'smart_form_parts',
  'smart_form_submissions',
  'therapy_sessions',
]);

export const GOVERNANCE_TABLES = new Set([
  'about_shares',
  'access_logs',
  'caregiver_shares',
  'child_shares',
  'report_shares',
]);

/**
 * Lista de crianças concedidas que DEVE entrar no predicado desta consulta —
 * ou `undefined` quando não entra nenhuma.
 *
 * É o único lugar onde a interação entre os dois mecanismos é decidida, para
 * que `buildWhere` e `scopedById` não possam divergir:
 *
 * - sem concessão (lista ausente ou vazia): `undefined`. É o caso do
 *   responsável sem equipe, e o SQL emitido continua sendo, letra por letra,
 *   o de antes do care team existir;
 * - tabela sem `child_id`: `undefined`. Não há o que conceder ali;
 * - tabela de governança/compartilhamento: `undefined`. Care team nunca
 *   ganha acesso a tabelas de compartilhamento ou trilha de auditoria;
 * - sob delegação: `undefined`. A DELEGAÇÃO ESTREITA, NUNCA ALARGA — a
 *   requisição já está presa a uma única criança, cujas linhas pertencem ao
 *   dono sob o qual a consulta corre, então a disjunção não alcançaria nenhuma
 *   linha a mais; só afrouxaria o predicado do dono por nada.
 */
function grantedChildIds(childScoped: boolean, table?: string): string[] | undefined {
  const { restrictedToChildId, careTeamChildIds } = currentScope();
  if (restrictedToChildId || !childScoped) return undefined;
  if (table && GOVERNANCE_TABLES.has(table)) return undefined;
  return careTeamChildIds && careTeamChildIds.length > 0 ? careTeamChildIds : undefined;
}

/**
 * Predicado do dono quando existe concessão: o registro é alcançável ou por
 * ser da conta de quem chama, ou por a criança estar entre as concedidas.
 * `ANY($n::uuid[])` mantém a lista inteira num único parâmetro — o número de
 * placeholders não varia com o tamanho da equipe.
 */
function ownerOrGranted(userIndex: number, grantsIndex: number): string {
  return `(user_id = $${userIndex} OR child_id = ANY($${grantsIndex}::uuid[]))`;
}

/**
 * Predicado para buscar UM registro pelo id (leitura), já com o escopo da
 * requisição aplicado.
 */
export function scopedById(
  table: string,
  id: string,
  userId: string,
  /** Primeiro placeholder livre, para queries cujo SET já ocupa $1, $2, ... */
  startIndex = 1,
): { where: string; params: unknown[]; nextIndex: number } {
  const { restrictedToChildId } = currentScope();
  const i = startIndex;
  const childScoped = CHILD_SCOPED_TABLES.has(table);
  if (restrictedToChildId && childScoped) {
    return {
      where: `id = $${i} AND user_id = $${i + 1} AND child_id = $${i + 2}`,
      params: [id, userId, restrictedToChildId],
      nextIndex: i + 3,
    };
  }
  const granted = grantedChildIds(childScoped, table);
  if (granted) {
    return {
      where: `id = $${i} AND ${ownerOrGranted(i + 1, i + 2)}`,
      params: [id, userId, granted],
      nextIndex: i + 3,
    };
  }
  return { where: `id = $${i} AND user_id = $${i + 1}`, params: [id, userId], nextIndex: i + 2 };
}

/**
 * Predicado para ALTERAR ou APAGAR um registro pelo id.
 * Sob concessão do care team, restringe a escrita ao próprio autor
 * (`author_user_id = actingUserId`), impedindo que um membro altere ou apague
 * registros criados pelos pais ou por outros profissionais.
 */
export function scopedWriteById(
  table: string,
  id: string,
  userId: string,
  startIndex = 1,
): { where: string; params: unknown[]; nextIndex: number } {
  const { restrictedToChildId, actingUserId } = currentScope();
  const i = startIndex;
  const childScoped = CHILD_SCOPED_TABLES.has(table);
  if (restrictedToChildId && childScoped) {
    return {
      where: `id = $${i} AND user_id = $${i + 1} AND child_id = $${i + 2}`,
      params: [id, userId, restrictedToChildId],
      nextIndex: i + 3,
    };
  }
  const granted = grantedChildIds(childScoped, table);
  if (granted && actingUserId) {
    return {
      where: `id = $${i} AND (user_id = $${i + 1} OR (child_id = ANY($${i + 2}::uuid[]) AND author_user_id = $${i + 3}))`,
      params: [id, userId, granted, actingUserId],
      nextIndex: i + 4,
    };
  }
  return { where: `id = $${i} AND user_id = $${i + 1}`, params: [id, userId], nextIndex: i + 2 };
}

/**
 * Predicado estritamente do dono (sem expansão para care team).
 * Usado em tabelas de governança/compartilhamento e operações exclusivas do titular.
 */
export function scopedOwnerById(
  table: string,
  id: string,
  userId: string,
  startIndex = 1,
): { where: string; params: unknown[]; nextIndex: number } {
  const { restrictedToChildId } = currentScope();
  const i = startIndex;
  const childScoped = CHILD_SCOPED_TABLES.has(table);
  if (restrictedToChildId && childScoped) {
    return {
      where: `id = $${i} AND user_id = $${i + 1} AND child_id = $${i + 2}`,
      params: [id, userId, restrictedToChildId],
      nextIndex: i + 3,
    };
  }
  return { where: `id = $${i} AND user_id = $${i + 1}`, params: [id, userId], nextIndex: i + 2 };
}

/**
 * `children` é o caso que não cabe em `scopedById`: a criança é identificada
 * pela própria coluna `id`, não por `child_id`, então o predicado
 * "dono OU concedido" tem de casar por outra coluna.
 *
 * Vive à parte de propósito, e só é usado na LEITURA. `PgChildRepository` usa
 * `scopedById('children', ...)` também no DELETE — ensinar a concessão lá
 * dentro daria a um membro da equipe o poder de apagar a criança de uma
 * família. Leitura e destruição compartilham um helper hoje; a concessão
 * entra só de um lado, e é por isso que este helper existe em vez de uma
 * entrada em `CHILD_SCOPED_TABLES`.
 *
 * Sem concessão o SQL é idêntico ao de `scopedById('children', ...)`.
 */
export function scopedChildRead(
  id: string,
  userId: string,
): { where: string; params: unknown[] } {
  // Mesma decisão que `scopedById` toma (inclusive "sob delegação não entra"),
  // para que os dois não possam divergir.
  const grants = grantedChildIds(true);

  if (!grants) return { where: `id = $1 AND user_id = $2`, params: [id, userId] };
  return {
    where: `id = $1 AND (user_id = $2 OR id = ANY($3::uuid[]))`,
    params: [id, userId, grants],
  };
}

/**
 * Specification for a single filter field: which DB column and operator to use.
 * Defaults to `=` when operator is omitted.
 */
export type FilterSpec = [column: string, operator?: '>=' | '<=' | '='];

/**
 * Build a parameterised WHERE clause from userId + an optional filters object.
 *
 * @param userId   Always the first condition (`user_id = $1`).
 * @param filters  Object whose keys are looked up in `mapping` to produce conditions.
 * @param mapping  Maps filter-object keys → [sql_column, operator?].
 *                 Keys present in `mapping` but missing/undefined/null in `filters` are skipped.
 *                 Keys in `filters` that are NOT in `mapping` are ignored (e.g. `page`, `limit`).
 *
 * @returns `{ where, params, nextIndex }` ready to splice into a query.
 */
export function buildWhere(
  userId: string,
  filters: Record<string, unknown> | undefined,
  mapping: Record<string, FilterSpec>,
): { where: string; params: unknown[]; nextIndex: number } {
  const params: unknown[] = [userId];
  let idx = 2;

  // `buildWhere` não recebe o nome da tabela — e a assinatura é fixa, porque
  // 9 chamadas e ~20 repositórios dependem dela. O sinal de que a listagem é
  // child-scoped está no próprio mapping: uma listagem cuja tabela tem
  // `child_id` mapeia esse filtro (todas as 9 mapeiam). Se um dia alguma não
  // mapear, o efeito é a concessão NÃO entrar — quem foi convidado vê menos,
  // nunca mais. `delegationScopeCoverage.int.test.ts` guarda esse acordo.
  const mappingIsChildScoped = Object.values(mapping).some(([column]) => column === 'child_id');

  // Concessão do care team: o dono deixa de ser a única forma de alcançar a
  // linha. Um único parâmetro (`$2`), independentemente do tamanho da equipe.
  const granted = grantedChildIds(mappingIsChildScoped);
  const conditions: string[] = [granted ? ownerOrGranted(1, idx++) : 'user_id = $1'];
  if (granted) params.push(granted);

  // Sob delegação a listagem já vem com `childId` preenchido pelo middleware,
  // mas isso depende de a listagem ter esse filtro no mapping. Aplicar aqui
  // também fecha o caso de um mapping que não o tenha — a restrição passa a
  // ser propriedade do construtor de SQL, não de cada chamada.
  const { restrictedToChildId } = currentScope();
  if (restrictedToChildId && !mappingIsChildScoped) {
    conditions.push(`child_id = $${idx++}`);
    params.push(restrictedToChildId);
  }

  if (filters) {
    for (const [key, spec] of Object.entries(mapping)) {
      const val = filters[key];
      if (val !== undefined && val !== null) {
        const [column, operator = '='] = spec;
        conditions.push(`${column} ${operator} $${idx++}`);
        params.push(val);
      }
    }
  }

  return { where: conditions.join(' AND '), params, nextIndex: idx };
}
