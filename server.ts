import { buildAuthRouter as buildAccountsRouter } from './backend/watchdog_api/api/accounts_auth_routes';
import { buildAccessRouter } from './backend/watchdog_api/api/access_routes';
import { crossSiteGuard } from './backend/watchdog_api/api/admission_gate';
import { AdmissionRepository } from './backend/watchdog_api/db/repositories/admission';
import { AdmissionService } from './backend/watchdog_api/identity/admission';
import { SignInService, signInPepper } from './backend/watchdog_api/identity/sign_in';
import { MailService, loadAccessMessages } from './backend/watchdog_api/mail';
import { appendAudit } from './backend/watchdog_api/db/repositories/audit';
import { secretStore } from './backend/watchdog_api/secrets';
import { PaperOperationService } from './backend/watchdog_api/services/paper_operations';
import { PaperComparisonService } from './backend/watchdog_api/services/paper_comparisons';
import { PaperComparisonsRepository } from './backend/watchdog_api/db/repositories/paper_comparisons';
import { PaperOperationsRepository } from './backend/watchdog_api/db/repositories/paper_operations';
import express from 'express';
import { buildDiagnosticRouter } from './backend/watchdog_api/api/diagnostic_routes';
import { AuditRepository } from './backend/watchdog_api/db/repositories/audit';
import { WorkbenchRepository } from './backend/watchdog_api/db/repositories/workbench';
import { WorkbenchService } from './backend/watchdog_api/workbench/service';
import { loadWorkbenchProfile } from './backend/watchdog_api/config/workbench';
import { buildWorkbenchRouter } from './backend/watchdog_api/api/workbench_routes';
import path from 'path';
import fs from 'fs';
import url from 'node:url';
import { buildApiRouter } from './backend/watchdog_api/api/routes';
import { traceMiddleware, errorHandler } from './backend/watchdog_api/api/middleware';
import { CLIENT_ERRORS_PATH, buildClientErrorHandlers, clientErrorLimitsFromEnv, isClientErrorPath } from './backend/watchdog_api/api/client_errors';
import { pruneDiagnostics, retentionFromEnv } from './backend/watchdog_api/diag/retention';
import { tracer } from './backend/watchdog_api/utils/tracer';
import { buildErrorEnvelope } from './backend/watchdog_api/utils/errors';
import { ExtractionDatasetService } from './backend/watchdog_api/services/extraction_dataset';
import { buildIdentity, assertAuthSafeForEnvironment, readAuthConfig } from './backend/watchdog_api/identity';
import { buildAuthRouter, principalMiddleware, requireInstallationAccess } from './backend/watchdog_api/api/auth_routes';
import { OwnerPaperRepository, FrozenFetchRepository } from './backend/watchdog_api/db/repositories/radar_inputs';
import { buildRadarMount } from './backend/watchdog_api/services/radar_wiring';
import { PrincipalRepository } from './backend/watchdog_api/db/repositories/principals';
import { db, sqlite, dbPath } from './backend/watchdog_api/db/client';
import { assertStorageSafeForEnvironment } from './backend/watchdog_api/storage/durability';
import { storeBackend, storePath } from './backend/watchdog_api/storage/client';
import { store } from './backend/watchdog_api/storage/client';
import { FieldReferenceRepository } from './backend/watchdog_api/db/repositories/field_reference';
import { FieldService } from './backend/watchdog_api/field/service';
import { loadFieldProfile } from './backend/watchdog_api/config/field';
import { buildFieldRouter } from './backend/watchdog_api/api/field_routes';
import { AutomationRepository } from './backend/watchdog_api/db/repositories/automation';
import {loadSourceAccessProfile} from './backend/watchdog_api/config/source_access';
import {SourceAccessService} from './backend/watchdog_api/services/source_access';
import {buildSourceAccessRouter} from './backend/watchdog_api/api/source_access_routes';
import { AutomationService } from './backend/watchdog_api/services/automation';
import { loadAutomationProfile } from './backend/watchdog_api/config/automation';
import { buildAutomationRouter, buildMemoryRouter } from './backend/watchdog_api/api/automation_routes';
import { SettingsRepository } from './backend/watchdog_api/db/repositories/settings';
import { UserVault } from './backend/watchdog_api/secrets/user_vault';
import { loadAssistantProfile } from './backend/watchdog_api/config/assistant';
import { ResearchRepository } from './backend/watchdog_api/db/repositories/research';
import { PaperIntakeService } from './backend/watchdog_api/services/paper_intake';
import { ExtractionWorkshop } from './backend/watchdog_api/services/extraction_workshop';
import { buildResearchRouter } from './backend/watchdog_api/api/research_routes';
import { AssistantService } from './backend/watchdog_api/services/assistant';
import { ResearchPlans } from './backend/watchdog_api/services/research_plans';
import { PersonalSearch } from './backend/watchdog_api/services/personal_search';
import { ReplicationMeasurements } from './backend/watchdog_api/services/replication_measurements';
import { buildReplicationMeasurementRouter } from './backend/watchdog_api/api/replication_measurement_routes';
import { TextRequests, httpFetcher, readRequestConfig } from './backend/watchdog_api/services/text_requests';
import { TextRequestRepository } from './backend/watchdog_api/db/repositories/text_requests';
import { buildTextRequestRouter } from './backend/watchdog_api/api/text_request_routes';
import { RunRepository } from './backend/watchdog_api/db/repositories/runs';
import { RunShareRepository } from './backend/watchdog_api/db/repositories/run_shares';
import { RunShares } from './backend/watchdog_api/services/run_shares';
import { buildRunShareRouter } from './backend/watchdog_api/api/run_share_routes';
import { latestLiveJh16Run } from './backend/watchdog_api/services/jh16_trends';
import { StudyProtocolRepository } from './backend/watchdog_api/db/repositories/study_protocols';
import { RunOrchestrator } from './backend/watchdog_api/services/run_orchestrator';
import { MethodSpecRepository } from './backend/watchdog_api/db/repositories/method_specs';
import { buildSettingsRouter } from './backend/watchdog_api/api/settings_routes';
import { buildSearchRouter } from './backend/watchdog_api/api/search_routes';
import { SearchRepository } from './backend/watchdog_api/db/repositories/search';
import { ResearchProjectsRepository } from './backend/watchdog_api/db/repositories/research_projects';
import { ResearchProjectsService } from './backend/watchdog_api/services/research_projects';
import { buildResearchProjectsRouter } from './backend/watchdog_api/api/research_project_routes';

const app = express();
const PORT = Number(process.env.PORT ?? 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

// CORS
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, X-Trace-Id');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// Browser error reports parse their own body under a small limit (client_errors.ts);
// this parser must not read it first, or that limit would never apply.
const jsonBody = express.json({ limit: '2mb' });
app.use((req, res, next) => isClientErrorPath(req.path) ? next() : jsonBody(req, res, next));
app.use(traceMiddleware);

/**
 * Mounts identity and the API onto the app.
 *
 * Exported and called by both `startServer()` and the integration tests, so
 * there is exactly one wiring. When this lived inside `startServer()` the tests
 * imported an app with no routes and no principal on it — they were exercising
 * a different application from the one that ships, which is the failure mode a
 * test suite is least able to warn you about.
 */
export async function configureApp() {
  // Both checked before anything is mounted. An instance that becomes
  // reachable before its access rules are known, or before its data is known
  // to survive a restart, is what this ordering prevents.
  assertAuthSafeForEnvironment(readAuthConfig());
  assertStorageSafeForEnvironment({ env: process.env, dbPath, storeBackend, storePath });

  if (process.env.WATCHDOG_TRUST_PROXY) app.set('trust proxy',process.env.WATCHDOG_TRUST_PROXY);
  const authConfig = readAuthConfig();
  const admissionRepository = new AdmissionRepository(sqlite);
  const admission = authConfig.mode === 'accounts' ? new AdmissionService(admissionRepository,authConfig.grants,(...event) => appendAudit(sqlite,...event)) : undefined;
  const mail = admission ? new MailService(loadAccessMessages().messages) : undefined;
  const identity = await buildIdentity(process.env,undefined,undefined,admission ? {service:admission,repository:admissionRepository} : undefined);
  const signIn = admission && mail ? new SignInService(admissionRepository,mail,(await secretStore.resolve('env:SESSION_SIGNING_KEY')).use(signInPepper)) : undefined;
  const authDeps = {
    identity,
    principals: new PrincipalRepository(sqlite),
    secureCookies: IS_PRODUCTION,
    admission, admissionRepository, mail, signIn,
  };

  app.use(principalMiddleware(authDeps));
  if (admission) {
    app.use('/api',crossSiteGuard(mail!.publicUrl()));
    app.use('/api/auth',buildAccountsRouter(authDeps));
  }
  app.use('/api/auth', buildAuthRouter(authDeps));
  // Public privacy policy and terms (needed before sign-in, e.g. for Google's OAuth consent screen).
  // Contact and storage location are the operator's settings, never part of the code.
  app.get('/api/public/legal', (_req, res) => {
    const legal = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config/access/legal.json'), 'utf-8'));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...legal, settings: { contact: process.env.WATCHDOG_OPERATOR_CONTACT?.trim() || null, location: process.env.WATCHDOG_DATA_LOCATION?.trim() || null,
      url: process.env.WATCHDOG_PUBLIC_URL?.trim() || null, instance: 'WatchDog' } });
  });
  // The one unauthenticated write: before the installation gate, so a page that is not signed in
  // yet (or an applicant) can report its own failure; exactly this method and path, nothing else.
  // The accounts-mode cross-site guard above still applies.
  app.post(CLIENT_ERRORS_PATH, ...buildClientErrorHandlers(clientErrorLimitsFromEnv()));
  app.use('/api', requireInstallationAccess);
  app.use('/api/replication-radar', buildRadarMount({
    papers: new OwnerPaperRepository(sqlite),
    frozen: new FrozenFetchRepository(sqlite),
    store,
  }));
  if (admission && mail) app.use('/api/access',buildAccessRouter(admission,mail));
  app.use('/api/search', buildSearchRouter(new SearchRepository(sqlite, store)));
  app.use('/api/projects', buildResearchProjectsRouter(new ResearchProjectsService(new ResearchProjectsRepository(sqlite), store)));
  const fieldRepository = new FieldReferenceRepository(sqlite, store);
  const fieldService = new FieldService(fieldRepository, loadFieldProfile());
  app.use('/api/field', buildFieldRouter(fieldRepository, fieldService));
  const workbench = new WorkbenchRepository(sqlite, store);
  const workbenchService = new WorkbenchService(workbench, loadWorkbenchProfile());
  app.use('/api/workbench', buildWorkbenchRouter(workbench, workbenchService));
  const automationRepository = new AutomationRepository(sqlite, store);
  const automation = new AutomationService(automationRepository, loadAutomationProfile());
  const settings = new SettingsRepository(sqlite, store), assistantProfile = loadAssistantProfile();
  const vault = new UserVault(settings, process.env.WATCHDOG_VAULT_KEY_FILE ?? path.join(path.dirname(dbPath), 'secrets', 'master.key'));
  const assistant = new AssistantService(settings, vault, assistantProfile), search = new PersonalSearch(settings, vault, assistantProfile);
  const research = new ResearchRepository(sqlite), papers = new PaperIntakeService(research, assistant, automationRepository), extraction = new ExtractionWorkshop(research, assistant);
  const plans = new ResearchPlans(settings, automationRepository, assistantProfile, automation.profile,
    new RunOrchestrator(db, store, (id, owner, personal) => search.resolve(id, owner, personal)), new MethodSpecRepository(db), vault,
    owner => latestLiveJh16Run(db, owner), (owner, id) => new StudyProtocolRepository(db).get(owner, id));
  automation.handlers.set('catalog_refresh', async (job, checkpoint) => { checkpoint(); const catalog = await assistant.refreshCatalog(job.ownerId, 'openrouter'); checkpoint(); return { requests: 1, catalogHash: catalog.hash, models: catalog.models.length }; });
  automation.handlers.set('paper_review', (job, checkpoint) => papers.reviewJob(job,checkpoint));
  const paperOperations = new PaperOperationService(new PaperOperationsRepository(sqlite),research,workbenchService);
  const paperComparisons = new PaperComparisonService(new PaperComparisonsRepository(sqlite),paperOperations);
  app.use('/api/research', buildResearchRouter(research, papers, extraction, automationRepository, automation,new ExtractionDatasetService(research,workbench),paperOperations,paperComparisons));
  app.use('/api/settings', buildSettingsRouter(settings, assistant, vault, plans, owner => new StudyProtocolRepository(db).list(owner, 'jh2016')));
  app.use('/api/automation', buildAutomationRouter(automationRepository, automation));
  app.use('/api/memory', buildMemoryRouter(automationRepository));
  app.use('/api/source-access',buildSourceAccessRouter(new SourceAccessService(automationRepository.access,loadSourceAccessProfile(),automation.profile)));
  app.use('/api/diagnostics', buildDiagnosticRouter(new AuditRepository(sqlite)));
  const measurements = new ReplicationMeasurements(settings, vault, assistantProfile,
    new RunOrchestrator(db, store, (id, owner, personal) => search.resolve(id, owner, personal)), (owner, id) => new StudyProtocolRepository(db).get(owner, id));
  app.use('/api/replications', buildReplicationMeasurementRouter(measurements, new AuditRepository(sqlite)));
  // Requests from a pasted text: the literal part is started through the same plans and measurements as the UI.
  const textRequestRepo = new TextRequestRepository(db);
  const textRequests = new TextRequests(textRequestRepo, { fetcher: httpFetcher(readRequestConfig().config.fetch.max_bytes), store }, {
    jh16Plan: (owner, launch, name) => {
      const current = settings.get(owner, assistantProfile.defaults);
      const plan = plans.prepare(owner, { name, settingsHash: current.hash, baseline: launch.baseline, refreshMemory: false, scanPapers: false, dailyScan: false, paperScope: 'substances',
        ...(launch.trendsRegions ? { trendsRegions: launch.trendsRegions } : {}) });
      const l = plans.launch(owner, plan.id, plan.hash, plan.body.baseline?.methodHash ?? null);
      return { runIds: [l.runId, ...(l.extensionRunIds ?? []), ...(l.trendsRunIds ?? [])].filter(Boolean) as string[] };
    },
    measurement: (owner, t) => { const d = measurements.describe(owner, t)!; return { runIds: [measurements.launch(owner, t, { expectedPresetHash: d.preset_hash, dataRole: 'exploratory' }).runId] }; },
    intake: (owner, doc) => ({ documentId: research.saveDocument(owner, { title: doc.title.slice(0, 500), source: doc.source, text: doc.text.slice(0, 500000), coverage: doc.coverage, language: null, geography: [] }).id }),
    searchesToday: owner => settings.searchesToday(owner),
  });
  app.use('/api/text-requests', buildTextRequestRouter(textRequests, textRequestRepo, new RunRepository(db), new AuditRepository(sqlite)));
  const runShares = new RunShares(new RunShareRepository(sqlite), new RunRepository(db), (...event) => appendAudit(sqlite, ...event));
  app.use('/api/run-shares', buildRunShareRouter(runShares));
  app.use('/api', buildApiRouter(db, store, new AuditRepository(sqlite), assistant, runShares));
  app.use(errorHandler);

  return { app, identity, automation };
}

/** Crashes and stray rejections leave a full record, not just whatever Node prints. */
function installProcessDiagnostics() {
  const record = (kind: string, error: unknown) => {
    const err = error instanceof Error ? error : new Error(String(error));
    tracer.record('process-errors.jsonl', { kind, ...buildErrorEnvelope(err, { component: 'process', operation: kind }) });
    console.error(`[PROCESS] ${kind}: ${err.stack ?? err.message}`);
  };
  // Node's own behaviour is kept — both still end the process (systemd restarts
  // it); the difference is that the cause is written down first.
  process.on('unhandledRejection', reason => { record('unhandledRejection', reason); process.exit(1); });
  process.on('uncaughtException', error => { record('uncaughtException', error); process.exit(1); });
  const retention = retentionFromEnv();
  const prune = () => { try {
    const r = pruneDiagnostics(tracer.getLogDir(), retention);
    if (r.removed.length) console.log(`[DIAGNOSTICS] retention removed ${r.removed.join(', ')}; ${Math.round(r.bytes / 1048576)} MB kept`);
  } catch (error) { console.error(`[DIAGNOSTICS] retention failed: ${(error as Error).message}`); } };
  prune(); setInterval(prune, 3_600_000).unref();
  console.log(`Diagnostics: mode ${tracer.getMode()}, directory ${tracer.getLogDir()}, keep ${retention.days} days / ${Math.round(retention.maxBytes / 1048576)} MB`);
}

async function startServer() {
  installProcessDiagnostics();
  const { identity, automation } = await configureApp();
  automation.start();
  console.log(`Authentication: ${identity.mode} — ${identity.config.reason}`);
  console.log(`Blob store: ${storeBackend}${storeBackend === 'gcs' ? ` (${process.env.GCS_BUCKET})` : ` (${storePath})`}`);
  console.log(`Database:   ${dbPath}`);

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });
}

// Only start the server if this module is run directly
const isESMMain = typeof import.meta !== 'undefined' && 
                  import.meta.url?.startsWith('file:') && 
                  process.argv[1] === url.fileURLToPath(import.meta.url);

const isCJSMain = typeof require !== 'undefined' && require.main === module;

if (isESMMain || isCJSMain) {
  startServer();
}

export { app }; // Export for testing
