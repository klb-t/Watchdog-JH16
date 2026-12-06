import { MIGRATION_023_ACCOUNTS } from './023_accounts';
import { MIGRATION_024_MANUSCRIPT_EDITIONS } from './024_manuscript_editions';
import { MIGRATION_025_STUDY_PROTOCOLS } from './025_study_protocols';
import { MIGRATION_026_TEXT_REQUESTS } from './026_text_requests';
import { MIGRATION_027_BEARER_AND_RUN_SHARES } from './027_bearer_and_run_shares';
import { MIGRATION_028_APPLICATION_REASON_LANGUAGE } from './028_application_reason_language';
import { MIGRATION_052_REPLICATION_RADAR } from './052_replication_radar';
import { MIGRATION_053_RADAR_SNAPSHOT_OWNER_TRANSFER } from './053_radar_snapshot_owner_transfer';
import type { Database } from 'better-sqlite3';
import { MIGRATION_001_INITIAL_SCHEMA } from './001_initial_schema';
import { MIGRATION_002_ASSERTIONS } from './002_assertions';
import { MIGRATION_003_QUERY_PLAN_IDENTITY } from './003_query_plan_identity';
import { MIGRATION_004_PRINCIPALS } from './004_principals';
import { MIGRATION_005_ROLE_PROFILES } from './005_role_profiles';
import { MIGRATION_009_GEOMETRY_LAYERS } from './009_geometry_layers';
import { MIGRATION_008_WORKBENCH_PROFILES } from './008_workbench_profiles';
import { MIGRATION_007_WORKBENCH } from './007_workbench';
import { MIGRATION_006_FIELD_REFERENCE } from './006_field_reference';
import { MIGRATION_010_AUTOMATION } from './010_automation';
import { MIGRATION_011_PERSONAL_SETTINGS } from './011_personal_settings';
import { MIGRATION_012_ASSISTANT_PROFILES } from './012_assistant_profiles';
import { MIGRATION_013_RESEARCH_INTAKE } from './013_research_intake';
import { MIGRATION_015_PAPER_OPERATIONS } from './015_paper_operations';
import { MIGRATION_014_EXTRACTION_MAPPING_TEMPLATES } from './014_extraction_mapping_templates';
import { MIGRATION_016_REFERENCE_OBSERVATIONS } from './016_reference_observations';
import { MIGRATION_017_COLLECTION_CONTEXT } from './017_collection_context';
import { MIGRATION_018_SOURCE_WATCHES } from './018_source_watches';
import { MIGRATION_019_SOURCE_ACCESS } from './019_source_access';
import { MIGRATION_020_ADMISSION } from './020_admission';
import { MIGRATION_021_RESEARCH_PROJECTS } from './021_research_projects';
import { MIGRATION_022_PAPER_COMPARISONS } from './022_paper_comparisons';

export interface Migration {
  readonly id: string;
  readonly sql: string;
}

/**
 * Ordered. Never renumber, never edit an applied migration — add a new one.
 * The list is explicit rather than directory-scanned so the order is a fact of
 * the source, not of a filesystem listing.
 */
export const MIGRATIONS: readonly Migration[] = [
  { id: '001_initial_schema', sql: MIGRATION_001_INITIAL_SCHEMA },
  { id: '002_assertions', sql: MIGRATION_002_ASSERTIONS },
  { id: '003_query_plan_identity', sql: MIGRATION_003_QUERY_PLAN_IDENTITY },
  { id: '004_principals', sql: MIGRATION_004_PRINCIPALS },
  { id: '005_role_profiles', sql: MIGRATION_005_ROLE_PROFILES },
  { id: '006_field_reference', sql: MIGRATION_006_FIELD_REFERENCE },
  { id: '007_workbench', sql: MIGRATION_007_WORKBENCH },
  { id: '008_workbench_profiles', sql: MIGRATION_008_WORKBENCH_PROFILES },
  { id: '009_geometry_layers', sql: MIGRATION_009_GEOMETRY_LAYERS },
  { id: '010_automation', sql: MIGRATION_010_AUTOMATION },
  { id: '011_personal_settings', sql: MIGRATION_011_PERSONAL_SETTINGS },
  { id: '012_assistant_profiles', sql: MIGRATION_012_ASSISTANT_PROFILES },
  { id: '013_research_intake', sql: MIGRATION_013_RESEARCH_INTAKE },
  { id: '014_extraction_mapping_templates', sql: MIGRATION_014_EXTRACTION_MAPPING_TEMPLATES },
  { id: '015_paper_operations', sql: MIGRATION_015_PAPER_OPERATIONS },
  { id: '016_reference_observations', sql: MIGRATION_016_REFERENCE_OBSERVATIONS },
  { id: '017_collection_context', sql: MIGRATION_017_COLLECTION_CONTEXT },
  { id: '018_source_watches', sql: MIGRATION_018_SOURCE_WATCHES },
  { id: '019_source_access', sql: MIGRATION_019_SOURCE_ACCESS },
  { id: '020_admission', sql: MIGRATION_020_ADMISSION },
  { id: '021_research_projects', sql: MIGRATION_021_RESEARCH_PROJECTS },
  { id: '022_paper_comparisons', sql: MIGRATION_022_PAPER_COMPARISONS },
  { id: '023_accounts', sql: MIGRATION_023_ACCOUNTS },
  { id: '024_manuscript_editions', sql: MIGRATION_024_MANUSCRIPT_EDITIONS },
  { id: '025_study_protocols', sql: MIGRATION_025_STUDY_PROTOCOLS },
  { id: '026_text_requests', sql: MIGRATION_026_TEXT_REQUESTS },
  { id: '027_bearer_and_run_shares', sql: MIGRATION_027_BEARER_AND_RUN_SHARES },
  { id: '028_application_reason_language', sql: MIGRATION_028_APPLICATION_REASON_LANGUAGE },
  { id: '052_replication_radar', sql: MIGRATION_052_REPLICATION_RADAR },
  { id: '053_radar_snapshot_owner_transfer', sql: MIGRATION_053_RADAR_SNAPSHOT_OWNER_TRANSFER },
];

const MIGRATIONS_TABLE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);
`;

export interface MigrationResult {
  readonly applied: string[];
  readonly alreadyPresent: string[];
}

/**
 * Applies every migration not yet recorded, in order, each in its own
 * transaction so a failure leaves the database at the last complete migration
 * rather than half-way through one.
 *
 * Idempotent: running it twice applies nothing the second time.
 */
export function runMigrations(sqlite: Database): MigrationResult {
  sqlite.exec(MIGRATIONS_TABLE);

  const applied: string[] = [];
  const alreadyPresent: string[] = [];

  const isApplied = sqlite.prepare('SELECT 1 FROM schema_migrations WHERE id = ?');
  const record = sqlite.prepare('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)');

  for (const migration of MIGRATIONS) {
    if (isApplied.get(migration.id)) {
      alreadyPresent.push(migration.id);
      continue;
    }
    const apply = sqlite.transaction(() => {
      sqlite.exec(migration.sql);
      record.run(migration.id, new Date().toISOString());
    });
    apply();
    applied.push(migration.id);
  }

  return { applied, alreadyPresent };
}

/** Table names the schema is expected to contain, for the E1.3 migration test. */
export function listTables(sqlite: Database): string[] {
  const rows = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as { name: string }[];
  return rows.map(r => r.name);
}
