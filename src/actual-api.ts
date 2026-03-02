import api from '@actual-app/api';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { BudgetFile, TransactionData, UpdateTransactionData } from './types.js';
import {
  APIAccountEntity,
  APICategoryEntity,
  APICategoryGroupEntity,
  APIPayeeEntity,
  APIScheduleEntity,
} from '@actual-app/api/@types/loot-core/src/server/api-models.js';
import {
  ImportTransactionEntity,
  RuleEntity,
  TransactionEntity,
} from '@actual-app/api/@types/loot-core/src/types/models/index.js';

const DEFAULT_DATA_DIR: string = path.resolve(os.homedir() || '.', '.actual');

// API initialization state
let initialized = false;
let initializing = false;
let initializationError: Error | null = null;

export type BudgetIdSource = 'env' | 'groupId' | 'cloudFileId' | 'id';

type IdLookupType = 'accounts' | 'schedules' | 'categories' | 'payees';

export interface BudgetSelection {
  id: string;
  source: BudgetIdSource;
}

export interface ImportTransactionsOptions {
  defaultCleared?: boolean;
  dryRun?: boolean;
}

export interface DeclarativeAction {
  method: string;
  params?: Record<string, unknown>;
}

type DeclarativeActionExecutor = (action: DeclarativeAction) => Promise<unknown>;
type RunImportStrategy = 'safe_batch';

export interface RunImportExecutionResult {
  mode: RunImportStrategy;
  results: unknown[];
  warning?: string;
  native_error?: string;
}

export type BudgetLoadMode = 'remote' | 'local';

export interface MetadataWarning {
  code: 'invalid_metadata' | 'metadata_rename_failed';
  path: string;
  message: string;
}

export interface RemoteBindingStatus {
  selected_budget_id: string | null;
  selected_budget_name: string | null;
  selected_budget_group_id: string | null;
  selected_budget_cloud_file_id: string | null;
  selected_budget_source: BudgetIdSource | 'unknown';
  source_mode: BudgetLoadMode;
  remote_mirror_found: boolean;
  explicit_sync_id: string | null;
  server_url_configured: boolean;
  data_dir: string;
  metadata_warnings: MetadataWarning[];
  account_count: number;
}

type RemoteBindingSnapshot = Omit<RemoteBindingStatus, 'account_count'>;

let lastRemoteBindingSnapshot: RemoteBindingSnapshot | null = null;

function getRunImportStrategy(): RunImportStrategy {
  const raw = (process.env.ACTUAL_RUN_IMPORT_STRATEGY || 'safe_batch').trim().toLowerCase();
  if (raw === 'native') {
    console.error(
      'ACTUAL_RUN_IMPORT_STRATEGY=native is currently disabled due upstream runImport instability (v_schedules crash). Falling back to safe_batch.'
    );
  }
  return 'safe_batch';
}

async function executeActions(
  actions: DeclarativeAction[],
  executor: DeclarativeActionExecutor,
  results: unknown[]
): Promise<void> {
  for (const action of actions) {
    results.push(await executor(action));
  }
}

export function selectBudgetDownloadId(budgets: BudgetFile[], explicitSyncId?: string): BudgetSelection {
  const explicit = explicitSyncId?.trim();
  if (explicit) {
    return { id: explicit, source: 'env' };
  }

  const firstBudget = budgets[0];
  if (!firstBudget) {
    throw new Error('No budgets found. Please create a budget in Actual first.');
  }

  if (firstBudget.groupId) {
    return { id: firstBudget.groupId, source: 'groupId' };
  }
  if (firstBudget.cloudFileId) {
    return { id: firstBudget.cloudFileId, source: 'cloudFileId' };
  }
  if (firstBudget.id) {
    return { id: firstBudget.id, source: 'id' };
  }

  throw new Error('Unable to determine budget sync id. Set ACTUAL_BUDGET_SYNC_ID explicitly.');
}

export function resolveSelectedBudgetRecord(budgets: BudgetFile[], explicitSyncId?: string): BudgetFile {
  const firstBudget = budgets[0];
  if (!firstBudget) {
    throw new Error('No budgets found. Please create a budget in Actual first.');
  }

  const explicit = explicitSyncId?.trim();
  if (!explicit) {
    return firstBudget;
  }

  const match = budgets.find(
    (budget) => budget.groupId === explicit || budget.cloudFileId === explicit || budget.id === explicit
  );
  if (!match) {
    const available = budgets
      .flatMap((budget) => [budget.groupId, budget.cloudFileId, budget.id].filter(Boolean))
      .map((value) => String(value));
    throw new Error(
      `ACTUAL_BUDGET_SYNC_ID "${explicit}" did not match any known budget identifiers. Available ids: ${available.join(', ')}`
    );
  }
  return match;
}

export function isRemoteOnlyBudget(budget: BudgetFile): boolean {
  return budget.state === 'remote' || (!budget.id && Boolean(budget.groupId || budget.cloudFileId));
}

export function hasRemoteBudgetMirror(budget: BudgetFile, budgets: BudgetFile[]): boolean {
  const identifiers = [budget.groupId, budget.cloudFileId].filter(Boolean) as string[];
  if (identifiers.length === 0) {
    return false;
  }

  return budgets.some((candidate) => {
    if (!isRemoteOnlyBudget(candidate)) {
      return false;
    }
    return identifiers.some((id) => candidate.groupId === id || candidate.cloudFileId === id);
  });
}

export function shouldLoadBudgetLocally(
  budget: BudgetFile,
  budgets: BudgetFile[],
  serverURL?: string,
  explicitSyncId?: string
): boolean {
  if (!budget.id) {
    return false;
  }
  if (!serverURL) {
    return true;
  }
  if (!budget.groupId && !budget.cloudFileId) {
    return true;
  }
  if (!hasRemoteBudgetMirror(budget, budgets)) {
    return true;
  }
  if (explicitSyncId?.trim()) {
    return false;
  }
  return false;
}

export function shouldRetryWithGroupId(
  error: unknown,
  attemptedId: string,
  budget: BudgetFile,
  explicitSyncId?: string
): boolean {
  if (explicitSyncId?.trim()) {
    return false;
  }
  if (!budget.groupId || budget.groupId === attemptedId) {
    return false;
  }
  if (!(error instanceof Error)) {
    return false;
  }

  const message = error.message.trim();
  if (!message) {
    // @actual-app/api can throw blank Error objects for failed sync attempts.
    return true;
  }
  return /budget\s+.+\s+not found|file-not-found|could not get remote files/i.test(message);
}

function getDownloadBudgetOptions(): { password: string } | undefined {
  if (process.env.ACTUAL_BUDGET_ENCRYPTION_PASSWORD) {
    return { password: process.env.ACTUAL_BUDGET_ENCRYPTION_PASSWORD };
  }
  return undefined;
}

function requireExplicitSyncIdForRemote(serverURL: string | undefined, explicitSyncId: string | undefined): void {
  if (!serverURL) {
    return;
  }
  if (explicitSyncId?.trim()) {
    return;
  }
  throw new Error(
    'ACTUAL_BUDGET_SYNC_ID is required when ACTUAL_SERVER_URL is set. This prevents accidental local-cache fallback in remote mode.'
  );
}

function requireRemoteServerUrl(serverURL: string | undefined): asserts serverURL is string {
  if (serverURL?.trim()) {
    return;
  }
  throw new Error(
    'ACTUAL_SERVER_URL is required. Local-only mode is disabled for this deployment to enforce a single source of truth.'
  );
}

function renameInvalidMetadataFile(filePath: string, reason: string): MetadataWarning {
  const suffix = new Date().toISOString().replace(/[:.]/g, '-');
  const renamedPath = `${filePath}.invalid-${suffix}`;

  try {
    fs.renameSync(filePath, renamedPath);
    return {
      code: 'invalid_metadata',
      path: filePath,
      message: `${reason} Renamed to ${path.basename(renamedPath)}.`,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      code: 'metadata_rename_failed',
      path: filePath,
      message: `${reason} Failed to rename: ${errorMessage}`,
    };
  }
}

export function sanitizeBudgetMetadataFiles(dataDir: string): MetadataWarning[] {
  const warnings: MetadataWarning[] = [];
  let entries: fs.Dirent[] = [];

  try {
    entries = fs.readdirSync(dataDir, { withFileTypes: true });
  } catch {
    return warnings;
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }

    const metadataPath = path.join(dataDir, entry.name, 'metadata.json');
    if (!fs.existsSync(metadataPath)) {
      continue;
    }

    let raw = '';
    try {
      raw = fs.readFileSync(metadataPath, 'utf8');
    } catch {
      continue;
    }

    if (raw.trim() === '') {
      warnings.push(renameInvalidMetadataFile(metadataPath, 'Found empty metadata.json.'));
      continue;
    }

    try {
      JSON.parse(raw);
    } catch (error) {
      const parseError = error instanceof Error ? error.message : String(error);
      warnings.push(renameInvalidMetadataFile(metadataPath, `Found invalid metadata.json (${parseError}).`));
    }
  }

  return warnings;
}

function listKnownBudgetIds(budgets: BudgetFile[]): string[] {
  const seen = new Set<string>();
  for (const budget of budgets) {
    for (const value of [budget.groupId, budget.cloudFileId, budget.id]) {
      if (!value) {
        continue;
      }
      seen.add(String(value));
    }
  }
  return [...seen];
}

function resolveDownloadSelection(
  budgets: BudgetFile[],
  selectedBudgetRecord: BudgetFile,
  explicitSyncId?: string
): BudgetSelection {
  const explicit = explicitSyncId?.trim();
  if (!explicit) {
    return selectBudgetDownloadId(budgets);
  }

  if (selectedBudgetRecord.groupId) {
    return { id: selectedBudgetRecord.groupId, source: 'groupId' };
  }
  if (selectedBudgetRecord.cloudFileId) {
    return { id: selectedBudgetRecord.cloudFileId, source: 'cloudFileId' };
  }
  if (selectedBudgetRecord.id) {
    return { id: selectedBudgetRecord.id, source: 'id' };
  }
  return { id: explicit, source: 'env' };
}

export function selectRemoteBackedBudgetCandidate(budgets: BudgetFile[]): BudgetFile | null {
  const candidates = budgets.filter(
    (budget) =>
      Boolean(budget.id) && Boolean(budget.groupId || budget.cloudFileId) && hasRemoteBudgetMirror(budget, budgets)
  );

  if (candidates.length === 0) {
    return null;
  }

  const household = candidates.find((budget) => typeof budget.name === 'string' && /household/i.test(budget.name));
  if (household) {
    return household;
  }

  return candidates[0] ?? null;
}

async function listBudgetsWithMetadataSanitization(dataDir: string): Promise<{
  budgets: BudgetFile[];
  metadataWarnings: MetadataWarning[];
}> {
  const metadataWarnings = sanitizeBudgetMetadataFiles(dataDir);
  const budgets = (await api.getBudgets()) as unknown as BudgetFile[];
  return { budgets, metadataWarnings };
}

/**
 * Initialize the Actual Budget API.
 */
export async function initActualApi(): Promise<void> {
  if (initialized) return;
  if (initializing) {
    while (initializing) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (initializationError) throw initializationError;
    return;
  }

  initializing = true;
  initializationError = null;

  try {
    console.error('Initializing Actual Budget API...');
    const dataDir = process.env.ACTUAL_DATA_DIR || DEFAULT_DATA_DIR;
    if (!fs.existsSync(dataDir)) {
      fs.mkdirSync(dataDir, { recursive: true });
    }

    const serverURL = process.env.ACTUAL_SERVER_URL;
    requireRemoteServerUrl(serverURL);
    const password = process.env.ACTUAL_PASSWORD;
    const explicitSyncId = process.env.ACTUAL_BUDGET_SYNC_ID;
    requireExplicitSyncIdForRemote(serverURL, explicitSyncId);
    const initConfig = { dataDir, serverURL, password: password ?? '' };

    await api.init(initConfig);

    const { budgets, metadataWarnings } = await listBudgetsWithMetadataSanitization(dataDir);
    if (!budgets || budgets.length === 0) {
      throw new Error('No budgets found. Please create a budget in Actual first.');
    }

    let selectedBudgetRecord: BudgetFile;
    try {
      selectedBudgetRecord = resolveSelectedBudgetRecord(budgets, explicitSyncId);
    } catch (error) {
      const fallback = selectRemoteBackedBudgetCandidate(budgets);
      if (!fallback) {
        throw error;
      }
      const fallbackId = fallback.groupId || fallback.cloudFileId || fallback.id || 'unknown';
      console.error(
        `Configured sync id could not be resolved. Auto-selecting remote-backed budget ${fallback.name} (${fallbackId}).`
      );
      selectedBudgetRecord = fallback;
    }

    let selectedBudget = resolveDownloadSelection(budgets, selectedBudgetRecord, explicitSyncId);
    let remoteMirrorFound = hasRemoteBudgetMirror(selectedBudgetRecord, budgets);
    let shouldLoadLocal = shouldLoadBudgetLocally(selectedBudgetRecord, budgets, serverURL, explicitSyncId);

    if (shouldLoadLocal && serverURL) {
      const fallback = selectRemoteBackedBudgetCandidate(budgets);
      if (fallback && fallback.id !== selectedBudgetRecord.id) {
        const fallbackId = fallback.groupId || fallback.cloudFileId || fallback.id || 'unknown';
        console.error(
          `Selected budget lacks remote mirror. Auto-selecting remote-backed budget ${fallback.name} (${fallbackId}).`
        );
        selectedBudgetRecord = fallback;
        selectedBudget = resolveDownloadSelection(budgets, selectedBudgetRecord, explicitSyncId);
        remoteMirrorFound = hasRemoteBudgetMirror(selectedBudgetRecord, budgets);
        shouldLoadLocal = shouldLoadBudgetLocally(selectedBudgetRecord, budgets, serverURL, explicitSyncId);
      }
    }

    console.error(`Loading budget (${selectedBudget.source}): ${selectedBudget.id}`);

    if (shouldLoadLocal && serverURL) {
      const identifiers = [selectedBudgetRecord.groupId, selectedBudgetRecord.cloudFileId, selectedBudgetRecord.id]
        .filter(Boolean)
        .join(', ');
      throw new Error(
        `Remote mode is enabled and selected budget cannot be safely loaded from remote metadata. Refusing local fallback. Budget identifiers: ${identifiers}`
      );
    }

    const downloadOptions = getDownloadBudgetOptions();

    try {
      await api.downloadBudget(selectedBudget.id, downloadOptions);
    } catch (error) {
      if (shouldRetryWithGroupId(error, selectedBudget.id, selectedBudgetRecord, explicitSyncId)) {
        const groupId = selectedBudgetRecord.groupId as string;
        console.error(`Retrying budget load with groupId: ${groupId}`);
        await api.downloadBudget(groupId, downloadOptions);
      } else {
        throw error;
      }
    }

    const sourceMode: BudgetLoadMode = 'remote';
    lastRemoteBindingSnapshot = {
      selected_budget_id: selectedBudgetRecord.id ?? null,
      selected_budget_name: selectedBudgetRecord.name ?? null,
      selected_budget_group_id: selectedBudgetRecord.groupId ?? null,
      selected_budget_cloud_file_id: selectedBudgetRecord.cloudFileId ?? null,
      selected_budget_source: selectedBudget.source,
      source_mode: sourceMode,
      remote_mirror_found: remoteMirrorFound,
      explicit_sync_id: explicitSyncId?.trim() || null,
      server_url_configured: Boolean(serverURL),
      data_dir: dataDir,
      metadata_warnings: metadataWarnings,
    };

    initialized = true;
    console.error('Actual Budget API initialized successfully');
  } catch (error) {
    console.error('Failed to initialize Actual Budget API:', error);
    initialized = false;
    try {
      await api.shutdown();
    } catch {
      // Ignore shutdown errors after a failed init attempt.
    }
    initializationError = error instanceof Error ? error : new Error(String(error));
    lastRemoteBindingSnapshot = null;
    throw initializationError;
  } finally {
    initializing = false;
  }
}

/**
 * Shutdown the Actual Budget API.
 */
export async function shutdownActualApi(): Promise<void> {
  if (!initialized) return;
  await api.shutdown();
  initialized = false;
  initializationError = null;
}

export async function resetActualApiState(): Promise<void> {
  try {
    await api.shutdown();
  } catch {
    // Best effort reset only.
  } finally {
    initialized = false;
    initializing = false;
    initializationError = null;
  }
}

export async function withRunImport(
  budgetName: string,
  actions: DeclarativeAction[],
  executor: DeclarativeActionExecutor
): Promise<RunImportExecutionResult> {
  await initActualApi();
  const results: unknown[] = [];
  const strategy = getRunImportStrategy();

  // Workaround: @actual-app/api runImport can crash due upstream import-mode schema/view bugs
  // ("no such table: v_schedules") after api/start-import. Always execute in safe_batch mode.
  if (strategy !== 'safe_batch') {
    throw new Error(`Unsupported run import strategy '${strategy}'.`);
  }
  await api.batchBudgetUpdates(async () => {
    await executeActions(actions, executor, results);
  });
  return {
    mode: 'safe_batch',
    results,
    warning:
      'Executed run_import in safe_batch mode due known upstream runImport instability. Native mode is intentionally disabled.',
  };
}

export async function withBatchBudgetUpdates(
  actions: DeclarativeAction[],
  executor: DeclarativeActionExecutor
): Promise<unknown[]> {
  await initActualApi();
  const results: unknown[] = [];

  await api.batchBudgetUpdates(async () => {
    for (const action of actions) {
      results.push(await executor(action));
    }
  });

  return results;
}

// ----------------------------
// SYSTEM
// ----------------------------

export async function getBudgets(): Promise<BudgetFile[]> {
  await initActualApi();
  const dataDir = process.env.ACTUAL_DATA_DIR || DEFAULT_DATA_DIR;
  const { budgets } = await listBudgetsWithMetadataSanitization(dataDir);
  return budgets;
}

export async function loadBudget(budgetId: string): Promise<void> {
  await initActualApi();
  return api.loadBudget(budgetId);
}

export async function downloadBudget(syncId: string, password?: string): Promise<void> {
  await initActualApi();
  const availableIds = listKnownBudgetIds(await getBudgets());
  if (!availableIds.includes(syncId)) {
    throw new Error(
      `Budget sync id "${syncId}" was not found among known budgets. Available ids: ${availableIds.join(', ')}`
    );
  }
  return api.downloadBudget(syncId, password ? { password } : undefined);
}

export async function syncBudget(): Promise<void> {
  await initActualApi();
  return api.sync();
}

export async function getServerVersion(): Promise<unknown> {
  await initActualApi();
  return api.getServerVersion();
}

export async function getIDByName(type: IdLookupType, name: string): Promise<string> {
  await initActualApi();
  return api.getIDByName(type, name);
}

// ----------------------------
// BUDGET
// ----------------------------

export async function getBudgetMonths(): Promise<string[]> {
  await initActualApi();
  return api.getBudgetMonths();
}

export async function getBudgetMonth(month: string): Promise<{
  month: string;
  incomeAvailable: number;
  lastMonthOverspent: number;
  forNextMonth: number;
  totalBudgeted: number;
  toBudget: number;
  fromLastMonth: number;
  totalIncome: number;
  totalSpent: number;
  totalBalance: number;
  categoryGroups: Record<string, unknown>[];
}> {
  await initActualApi();
  return api.getBudgetMonth(month);
}

export async function setBudgetAmount(month: string, categoryId: string, value: number): Promise<void> {
  await initActualApi();
  return api.setBudgetAmount(month, categoryId, value);
}

export async function setBudgetCarryover(month: string, categoryId: string, flag: boolean): Promise<void> {
  await initActualApi();
  return api.setBudgetCarryover(month, categoryId, flag);
}

export async function holdBudgetForNextMonth(month: string, amount: number): Promise<boolean> {
  await initActualApi();
  return api.holdBudgetForNextMonth(month, amount);
}

export async function resetBudgetHold(month: string): Promise<void> {
  await initActualApi();
  return api.resetBudgetHold(month);
}

// ----------------------------
// ACCOUNTS
// ----------------------------

export async function getAccounts(): Promise<APIAccountEntity[]> {
  await initActualApi();
  return api.getAccounts();
}

export async function createAccount(
  account: { name: string; type?: string; offbudget?: boolean },
  initialBalance?: number
): Promise<string> {
  await initActualApi();
  return api.createAccount(account as Parameters<typeof api.createAccount>[0], initialBalance);
}

export async function updateAccount(accountId: string, fields: Partial<APIAccountEntity>): Promise<void> {
  await initActualApi();
  return api.updateAccount(accountId, fields);
}

export async function closeAccount(
  accountId: string,
  transferAccountId?: string,
  transferCategoryId?: string
): Promise<void> {
  await initActualApi();
  return api.closeAccount(accountId, transferAccountId, transferCategoryId);
}

export async function reopenAccount(accountId: string): Promise<void> {
  await initActualApi();
  return api.reopenAccount(accountId);
}

export async function deleteAccount(accountId: string): Promise<void> {
  await initActualApi();
  return api.deleteAccount(accountId);
}

export async function getAccountBalance(accountId: string, cutoff?: Date): Promise<number> {
  await initActualApi();
  return api.getAccountBalance(accountId, cutoff);
}

export async function runBankSync(accountId?: string): Promise<void> {
  await initActualApi();
  return api.runBankSync(accountId ? { accountId } : undefined);
}

// ----------------------------
// CATEGORIES
// ----------------------------

export async function getCategories(): Promise<(APICategoryEntity | APICategoryGroupEntity)[]> {
  await initActualApi();
  return api.getCategories();
}

export async function getCategoryGroups(): Promise<APICategoryGroupEntity[]> {
  await initActualApi();
  return api.getCategoryGroups();
}

export async function createCategory(args: Record<string, unknown>): Promise<string> {
  await initActualApi();
  return api.createCategory(args as unknown as Omit<APICategoryEntity, 'id'>);
}

export async function updateCategory(id: string, args: Record<string, unknown>): Promise<unknown> {
  await initActualApi();
  return api.updateCategory(id, args);
}

export async function deleteCategory(id: string, transferCategoryId?: string): Promise<{ error?: string }> {
  await initActualApi();
  return api.deleteCategory(id, transferCategoryId);
}

export async function createCategoryGroup(args: Record<string, unknown>): Promise<string> {
  await initActualApi();
  return api.createCategoryGroup(args as unknown as Omit<APICategoryGroupEntity, 'id'>);
}

export async function updateCategoryGroup(id: string, args: Record<string, unknown>): Promise<void> {
  await initActualApi();
  return api.updateCategoryGroup(id, args);
}

export async function deleteCategoryGroup(id: string, transferCategoryId?: string): Promise<void> {
  await initActualApi();
  return api.deleteCategoryGroup(id, transferCategoryId);
}

// ----------------------------
// PAYEES
// ----------------------------

export async function getCommonPayees(): Promise<APIPayeeEntity[]> {
  await initActualApi();
  return api.getCommonPayees();
}

export async function getPayees(): Promise<APIPayeeEntity[]> {
  await initActualApi();
  return api.getPayees();
}

export async function createPayee(args: Record<string, unknown>): Promise<string> {
  await initActualApi();
  return api.createPayee(args as unknown as Omit<APIPayeeEntity, 'id'>);
}

export async function updatePayee(id: string, args: Record<string, unknown>): Promise<void> {
  await initActualApi();
  return api.updatePayee(id, args);
}

export async function deletePayee(id: string): Promise<void> {
  await initActualApi();
  return api.deletePayee(id);
}

export async function mergePayees(targetId: string, mergeIds: string[]): Promise<void> {
  await initActualApi();
  return api.mergePayees(targetId, mergeIds);
}

// ----------------------------
// RULES
// ----------------------------

export async function getRules(): Promise<RuleEntity[]> {
  await initActualApi();
  return api.getRules();
}

export async function getPayeeRules(id: string): Promise<RuleEntity[]> {
  await initActualApi();
  return api.getPayeeRules(id);
}

export async function createRule(args: Record<string, unknown>): Promise<RuleEntity> {
  await initActualApi();
  return api.createRule(args as unknown as Omit<RuleEntity, 'id'>);
}

export async function updateRule(args: Record<string, unknown>): Promise<RuleEntity> {
  await initActualApi();
  return api.updateRule(args as unknown as RuleEntity);
}

export async function deleteRule(id: string): Promise<boolean> {
  await initActualApi();
  return api.deleteRule(id);
}

// ----------------------------
// SCHEDULES
// ----------------------------

export async function getSchedules(): Promise<APIScheduleEntity[]> {
  await initActualApi();
  return api.getSchedules();
}

export async function createSchedule(schedule: Omit<APIScheduleEntity, 'id'>): Promise<string> {
  await initActualApi();
  return api.createSchedule(schedule);
}

export async function updateSchedule(
  scheduleId: string,
  fields: Partial<APIScheduleEntity>,
  resetNextDate?: boolean
): Promise<string> {
  await initActualApi();
  return api.updateSchedule(scheduleId, fields, resetNextDate);
}

export async function deleteSchedule(scheduleId: string): Promise<void> {
  await initActualApi();
  return api.deleteSchedule(scheduleId);
}

// ----------------------------
// TRANSACTIONS
// ----------------------------

export async function addTransactions(
  accountId: string,
  transactions: TransactionData[],
  options?: { learnCategories?: boolean; runTransfers?: boolean }
): Promise<'ok'> {
  await initActualApi();
  return api.addTransactions(accountId, transactions, options);
}

export async function createTransaction(accountId: string, data: TransactionData): Promise<string> {
  await initActualApi();
  return api.addTransactions(accountId, [data]) as unknown as string;
}

export async function importTransactions(
  accountId: string,
  transactions: ImportTransactionEntity[],
  options?: ImportTransactionsOptions
): Promise<unknown> {
  await initActualApi();
  return api.importTransactions(accountId, transactions, options);
}

export async function getTransactions(accountId: string, start: string, end: string): Promise<TransactionEntity[]> {
  await initActualApi();
  return api.getTransactions(accountId, start, end);
}

export async function updateTransaction(id: string, data: UpdateTransactionData): Promise<unknown> {
  await initActualApi();
  return api.updateTransaction(id, data as unknown as Partial<TransactionEntity>);
}

export async function deleteTransaction(id: string): Promise<unknown> {
  await initActualApi();
  return api.deleteTransaction(id);
}

export async function verifyRemoteBinding(): Promise<RemoteBindingStatus> {
  await initActualApi();

  const snapshot = lastRemoteBindingSnapshot;
  if (!snapshot) {
    throw new Error('Remote binding snapshot is unavailable. Initialization did not complete.');
  }

  const accounts = await api.getAccounts();
  return {
    ...snapshot,
    account_count: accounts.length,
  };
}
