/**
 * Guard test for LGPD Art. 18 §1 (portabilidade / DataExportService) coverage.
 *
 * Reads all CREATE TABLE statements from migrations/*.sql and verifies that
 * every table is either queried by DataExportService (CHILD_LINKED_QUERIES,
 * ACCOUNT_LEVEL_QUERIES, or children) or explicitly documented as excluded.
 */

import fs from 'fs';
import path from 'path';
import {
  ACCOUNT_LEVEL_QUERIES,
  CHILD_LINKED_QUERIES,
} from 'application/services/DataExportService';

const MIGRATIONS_DIR = path.resolve(__dirname, '../../../migrations');

const INTENTIONALLY_EXCLUDED = new Set([
  // Legacy share-grant metadata tables (token-bearing; not clinical/child content)
  'anamnese_shares',
  'assessment_shares',
  // A professional's "last visited" marker on their dashboard: their own
  // bookkeeping about when they looked, not the family's data.
  'professional_child_views',
  // Link secreto do feed .ics: é uma credencial de leitura, não dado a
  // exportar. Os eventos saem da agenda das crianças, que já são exportadas.
  'calendar_feeds',
  // Fila interna de arquivos que o S3 recusou apagar numa eliminação: a conta
  // já não existe quando a chave chega aqui, e não há dado do titular nela.
  'pending_storage_deletions',
  // Cache efêmero de resumos/pautas de IA derivados do relatório consolidado
  // (que já é exportado; o histórico persistido fica em `ai_summaries`).
  'ai_response_cache',
  // Contadores operacionais de rate limit com chave SHA-256; sem dado do titular.
  'rate_limit_buckets',
  // Contador operacional de teto diário de páginas lidas do Smart Forms (controle de custo/anti-abuso); sem dado clínico.
  'smart_form_daily_page_usage',
]);

function extractTablesFromMigrations(): string[] {
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const tables = new Set<string>();
  const createTableRegex = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-zA-Z0-9_]+)/gi;

  for (const file of files) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    let match: RegExpExecArray | null;
    while ((match = createTableRegex.exec(sql)) !== null) {
      tables.add(match[1].toLowerCase());
    }
  }
  return Array.from(tables).sort();
}

describe('DataExportService schema coverage (LGPD Art. 18 §1)', () => {
  test('every table in migrations/ is covered by DataExportService or explicitly excluded', () => {
    const allSql = [
      'FROM children',
      ...Object.values(CHILD_LINKED_QUERIES),
      ...Object.values(ACCOUNT_LEVEL_QUERIES),
    ].join('\n');

    const tables = extractTablesFromMigrations();
    expect(tables.length).toBeGreaterThan(0);

    const missing: string[] = [];
    for (const table of tables) {
      if (INTENTIONALLY_EXCLUDED.has(table)) continue;
      const tableRegex = new RegExp(`\\b${table}\\b`, 'i');
      if (!tableRegex.test(allSql)) {
        missing.push(table);
      }
    }

    expect(missing).toEqual([]);
  });

  test('report_shares export query never selects raw bearer token', () => {
    expect(CHILD_LINKED_QUERIES.reportShares).not.toContain('SELECT *');
    expect(CHILD_LINKED_QUERIES.reportShares).not.toMatch(/\btoken\b/i);
  });

  test('share and professional export queries never select invitation_token', () => {
    for (const sql of [
      CHILD_LINKED_QUERIES.childShares,
      ACCOUNT_LEVEL_QUERIES.professionals,
      ACCOUNT_LEVEL_QUERIES.caregiverSharesGranted,
      ACCOUNT_LEVEL_QUERIES.caregiverSharesReceived,
    ]) {
      expect(sql).not.toContain('SELECT *');
      expect(sql).not.toMatch(/\binvitation_token\b/i);
    }
  });
});
