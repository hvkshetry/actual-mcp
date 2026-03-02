import { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  DeclarativeAction,
  addTransactions,
  closeAccount,
  createAccount,
  createCategory,
  createCategoryGroup,
  createPayee,
  createRule,
  createSchedule,
  deleteAccount,
  deleteCategory,
  deleteCategoryGroup,
  deletePayee,
  deleteRule,
  deleteSchedule,
  deleteTransaction,
  downloadBudget,
  getAccountBalance,
  getAccounts,
  getBudgetMonth,
  getBudgetMonths,
  getBudgets,
  getCategories,
  getCategoryGroups,
  getCommonPayees,
  getPayeeRules,
  getPayees,
  getRules,
  getSchedules,
  getServerVersion,
  getTransactions,
  holdBudgetForNextMonth,
  importTransactions,
  loadBudget,
  mergePayees,
  reopenAccount,
  resetBudgetHold,
  runBankSync,
  setBudgetAmount,
  setBudgetCarryover,
  syncBudget,
  updateAccount,
  updateCategory,
  updateCategoryGroup,
  updatePayee,
  updateRule,
  updateSchedule,
  updateTransaction,
  verifyRemoteBinding,
  withBatchBudgetUpdates,
  withRunImport,
} from '../actual-api.js';
import type { ToolInput } from '../types.js';
import { successWithJson } from '../utils/response.js';
import { getDateRange } from '../utils.js';
import * as balanceHistory from './balance-history/index.js';
import * as monthlySummary from './monthly-summary/index.js';
import * as spendingByCategory from './spending-by-category/index.js';

type ToolName =
  | 'system'
  | 'account'
  | 'transaction'
  | 'budget'
  | 'category'
  | 'payee'
  | 'rule'
  | 'schedule'
  | 'analytics';

interface EnvelopeError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

interface ToolEnvelope {
  ok: boolean;
  tool: ToolName;
  operation: string;
  as_of: string;
  data: unknown;
  error: EnvelopeError | null;
  provenance: {
    endpoint_or_method: string;
    adapter: string;
  };
}

interface ConsolidatedTool {
  schema: Tool;
  handler: (args: unknown) => Promise<CallToolResult>;
}

const VALID_ID_TYPES = ['accounts', 'schedules', 'categories', 'payees'] as const;

const RecordSchema = z.record(z.string(), z.unknown());
const ActionSchema = z
  .object({
    method: z.string().min(1),
    params: RecordSchema.optional(),
  })
  .passthrough();

const SystemArgsSchema = z
  .object({
    operation: z.string(),
    budget_id: z.string().optional(),
    budget_name: z.string().optional(),
    sync_id: z.string().optional(),
    password: z.string().optional(),
    account_id: z.string().optional(),
    id_type: z.enum(VALID_ID_TYPES).optional(),
    name: z.string().optional(),
    actions: z.array(ActionSchema).optional(),
  })
  .passthrough();

const AccountArgsSchema = z
  .object({
    operation: z.string(),
    account_id: z.string().optional(),
    account: RecordSchema.optional(),
    fields: RecordSchema.optional(),
    initial_balance: z.number().optional(),
    cutoff_date: z.string().optional(),
    transfer_account_id: z.string().optional(),
    transfer_category_id: z.string().optional(),
  })
  .passthrough();

const TransactionArgsSchema = z
  .object({
    operation: z.string(),
    account_id: z.string().optional(),
    transaction_id: z.string().optional(),
    start_date: z.string().optional(),
    end_date: z.string().optional(),
    data: RecordSchema.optional(),
    transactions: z.array(RecordSchema).optional(),
    learn_categories: z.boolean().optional(),
    run_transfers: z.boolean().optional(),
    default_cleared: z.boolean().optional(),
    dry_run: z.boolean().optional(),
  })
  .passthrough();

const BudgetArgsSchema = z
  .object({
    operation: z.string(),
    month: z.string().optional(),
    category_id: z.string().optional(),
    value: z.number().optional(),
    carryover: z.boolean().optional(),
    amount: z.number().optional(),
  })
  .passthrough();

const CategoryArgsSchema = z
  .object({
    operation: z.string(),
    category_id: z.string().optional(),
    group_id: z.string().optional(),
    transfer_category_id: z.string().optional(),
    data: RecordSchema.optional(),
  })
  .passthrough();

const PayeeArgsSchema = z
  .object({
    operation: z.string(),
    payee_id: z.string().optional(),
    target_id: z.string().optional(),
    merge_ids: z.array(z.string()).optional(),
    data: RecordSchema.optional(),
  })
  .passthrough();

const RuleArgsSchema = z
  .object({
    operation: z.string(),
    rule_id: z.string().optional(),
    payee_id: z.string().optional(),
    data: RecordSchema.optional(),
  })
  .passthrough();

const ScheduleArgsSchema = z
  .object({
    operation: z.string(),
    schedule_id: z.string().optional(),
    data: RecordSchema.optional(),
    reset_next_date: z.boolean().optional(),
  })
  .passthrough();

const AnalyticsArgsSchema = z
  .object({
    operation: z.string(),
    account_id: z.string().optional(),
    start_date: z.string().optional(),
    end_date: z.string().optional(),
    include_income: z.boolean().optional(),
    include_off_budget: z.boolean().optional(),
    months: z.number().optional(),
  })
  .passthrough();

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeOperation(operation: string): string {
  return operation.trim().toLowerCase();
}

function toCallResult(payload: ToolEnvelope): CallToolResult {
  return successWithJson(payload);
}

function successEnvelope(
  tool: ToolName,
  operation: string,
  endpointOrMethod: string,
  data: unknown,
  adapter = '@actual-app/api'
): ToolEnvelope {
  return {
    ok: true,
    tool,
    operation,
    as_of: nowIso(),
    data,
    error: null,
    provenance: {
      endpoint_or_method: endpointOrMethod,
      adapter,
    },
  };
}

function failureEnvelope(
  tool: ToolName,
  operation: string,
  endpointOrMethod: string,
  code: string,
  message: string,
  details?: Record<string, unknown>,
  adapter = '@actual-app/api'
): ToolEnvelope {
  return {
    ok: false,
    tool,
    operation,
    as_of: nowIso(),
    data: null,
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
    provenance: {
      endpoint_or_method: endpointOrMethod,
      adapter,
    },
  };
}

function parseErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function validationFailure(
  tool: ToolName,
  operation: string,
  endpointOrMethod: string,
  message: string,
  details?: Record<string, unknown>
): CallToolResult {
  return toCallResult(failureEnvelope(tool, operation, endpointOrMethod, 'invalid_input', message, details));
}

function unknownOperationFailure(
  tool: ToolName,
  operation: string,
  validOperations: readonly string[]
): CallToolResult {
  return toCallResult(
    failureEnvelope(tool, operation, 'N/A', 'invalid_operation', `Unknown operation: ${operation}`, {
      valid_operations: [...validOperations],
    })
  );
}

async function execute(
  tool: ToolName,
  operation: string,
  endpointOrMethod: string,
  fn: () => Promise<unknown>,
  adapter = '@actual-app/api'
): Promise<CallToolResult> {
  try {
    const data = await fn();
    return toCallResult(successEnvelope(tool, operation, endpointOrMethod, data, adapter));
  } catch (error) {
    return toCallResult(
      failureEnvelope(tool, operation, endpointOrMethod, 'request_failed', parseErrorMessage(error), undefined, adapter)
    );
  }
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${field} is required.`);
  }
  return value;
}

function requireNumber(value: unknown, field: string): number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    throw new Error(`${field} must be a number.`);
  }
  return value;
}

function requireBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') {
    throw new Error(`${field} must be a boolean.`);
  }
  return value;
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function requireArray(value: unknown, field: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${field} must be an array.`);
  }
  return value;
}

async function safeResolveId(
  idType: (typeof VALID_ID_TYPES)[number],
  name: string
): Promise<{
  id: string | null;
  id_type: (typeof VALID_ID_TYPES)[number];
  name: string;
  found: boolean;
}> {
  const target = name.trim().toLowerCase();

  if (!target) {
    return { id: null, id_type: idType, name, found: false };
  }

  if (idType === 'accounts') {
    const rows = await getAccounts();
    const match = rows.find((row) => typeof row.name === 'string' && row.name.trim().toLowerCase() === target);
    return { id: match?.id ?? null, id_type: idType, name, found: Boolean(match?.id) };
  }

  if (idType === 'schedules') {
    const rows = await getSchedules();
    const match = rows.find((row) => {
      const label = (row as { name?: unknown }).name;
      return typeof label === 'string' && label.trim().toLowerCase() === target;
    });
    const id = (match as { id?: unknown } | undefined)?.id;
    return { id: typeof id === 'string' ? id : null, id_type: idType, name, found: typeof id === 'string' };
  }

  if (idType === 'categories') {
    const rows = await getCategories();
    const match = rows.find((row) => {
      const label = (row as { name?: unknown }).name;
      return typeof label === 'string' && label.trim().toLowerCase() === target;
    });
    const id = (match as { id?: unknown } | undefined)?.id;
    return { id: typeof id === 'string' ? id : null, id_type: idType, name, found: typeof id === 'string' };
  }

  const rows = await getPayees();
  const match = rows.find((row) => typeof row.name === 'string' && row.name.trim().toLowerCase() === target);
  return { id: match?.id ?? null, id_type: idType, name, found: Boolean(match?.id) };
}

async function executeDeclarativeAction(action: DeclarativeAction): Promise<unknown> {
  const method = normalizeOperation(action.method);
  const params = action.params ?? {};

  switch (method) {
    case 'set_budget_amount': {
      const month = requireString(params.month, 'month');
      const categoryId = requireString(params.category_id, 'category_id');
      const value = requireNumber(params.value, 'value');
      await setBudgetAmount(month, categoryId, value);
      return { method, ok: true };
    }

    case 'set_budget_carryover': {
      const month = requireString(params.month, 'month');
      const categoryId = requireString(params.category_id, 'category_id');
      const carryover = requireBoolean(params.carryover, 'carryover');
      await setBudgetCarryover(month, categoryId, carryover);
      return { method, ok: true };
    }

    case 'hold_budget_for_next_month': {
      const month = requireString(params.month, 'month');
      const amount = requireNumber(params.amount, 'amount');
      const held = await holdBudgetForNextMonth(month, amount);
      return { method, held };
    }

    case 'reset_budget_hold': {
      const month = requireString(params.month, 'month');
      await resetBudgetHold(month);
      return { method, ok: true };
    }

    case 'add_transactions': {
      const accountId = requireString(params.account_id, 'account_id');
      const transactions = requireArray(params.transactions, 'transactions') as Record<string, unknown>[];
      const result = await addTransactions(accountId, transactions as never, {
        learnCategories: params.learn_categories === true,
        runTransfers: params.run_transfers === true,
      });
      return { method, result };
    }

    case 'import_transactions': {
      const accountId = requireString(params.account_id, 'account_id');
      const transactions = requireArray(params.transactions, 'transactions');
      const result = await importTransactions(accountId, transactions as never, {
        defaultCleared: params.default_cleared === true,
        dryRun: params.dry_run === true,
      });
      return { method, result };
    }

    case 'update_transaction': {
      const transactionId = requireString(params.transaction_id, 'transaction_id');
      const fields = requireRecord(params.fields, 'fields');
      const result = await updateTransaction(transactionId, fields as never);
      return { method, result };
    }

    case 'delete_transaction': {
      const transactionId = requireString(params.transaction_id, 'transaction_id');
      const result = await deleteTransaction(transactionId);
      return { method, result };
    }

    case 'create_category': {
      const data = requireRecord(params.data, 'data');
      const categoryId = await createCategory(data);
      return { method, category_id: categoryId };
    }

    case 'update_category': {
      const categoryId = requireString(params.category_id, 'category_id');
      const data = requireRecord(params.data, 'data');
      const result = await updateCategory(categoryId, data);
      return { method, result };
    }

    case 'delete_category': {
      const categoryId = requireString(params.category_id, 'category_id');
      const transferCategoryId =
        typeof params.transfer_category_id === 'string' ? params.transfer_category_id : undefined;
      const result = await deleteCategory(categoryId, transferCategoryId);
      return { method, result };
    }

    case 'create_payee': {
      const data = requireRecord(params.data, 'data');
      const payeeId = await createPayee(data);
      return { method, payee_id: payeeId };
    }

    case 'update_payee': {
      const payeeId = requireString(params.payee_id, 'payee_id');
      const data = requireRecord(params.data, 'data');
      await updatePayee(payeeId, data);
      return { method, ok: true };
    }

    case 'delete_payee': {
      const payeeId = requireString(params.payee_id, 'payee_id');
      await deletePayee(payeeId);
      return { method, ok: true };
    }

    case 'create_rule': {
      const data = requireRecord(params.data, 'data');
      const rule = await createRule(data);
      return { method, rule };
    }

    case 'update_rule': {
      const data = requireRecord(params.data, 'data');
      const rule = await updateRule(data);
      return { method, rule };
    }

    case 'delete_rule': {
      const ruleId = requireString(params.rule_id, 'rule_id');
      const deleted = await deleteRule(ruleId);
      return { method, deleted };
    }

    default:
      throw new Error(`Unsupported action method '${action.method}'.`);
  }
}

const SYSTEM_OPERATIONS = [
  'list_budgets',
  'load_budget',
  'download_budget',
  'verify_remote_binding',
  'sync',
  'run_bank_sync',
  'resolve_id',
  'server_version',
  'run_import',
  'batch_budget_updates',
] as const;

async function handleSystem(args: unknown): Promise<CallToolResult> {
  const tool: ToolName = 'system';
  const parsed = SystemArgsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return validationFailure(tool, 'unknown', 'N/A', parsed.error.message);
  }

  const input = parsed.data;
  const operation = normalizeOperation(input.operation);
  if (!SYSTEM_OPERATIONS.includes(operation as (typeof SYSTEM_OPERATIONS)[number])) {
    return unknownOperationFailure(tool, operation, SYSTEM_OPERATIONS);
  }

  switch (operation) {
    case 'list_budgets':
      return execute(tool, operation, 'getBudgets', async () => getBudgets());

    case 'load_budget': {
      if (!input.budget_id) {
        return validationFailure(tool, operation, 'loadBudget', 'budget_id is required.');
      }
      return execute(tool, operation, 'loadBudget', async () => {
        await loadBudget(input.budget_id as string);
        return { ok: true, budget_id: input.budget_id };
      });
    }

    case 'download_budget': {
      if (!input.sync_id) {
        return validationFailure(tool, operation, 'downloadBudget', 'sync_id is required.');
      }
      const budgets = await getBudgets();
      const knownIds = new Set<string>();
      for (const budget of budgets) {
        for (const value of [budget.id, budget.groupId, budget.cloudFileId]) {
          if (value) {
            knownIds.add(value);
          }
        }
      }

      if (!knownIds.has(input.sync_id)) {
        return validationFailure(
          tool,
          operation,
          'downloadBudget',
          `sync_id "${input.sync_id}" was not found among known budgets.`,
          { known_sync_ids: [...knownIds] }
        );
      }

      return execute(tool, operation, 'downloadBudget', async () => {
        await downloadBudget(input.sync_id as string, input.password);
        return { ok: true, sync_id: input.sync_id };
      });
    }

    case 'verify_remote_binding':
      return execute(tool, operation, 'verifyRemoteBinding', async () => verifyRemoteBinding());

    case 'sync':
      return execute(tool, operation, 'sync', async () => {
        await syncBudget();
        return { ok: true };
      });

    case 'run_bank_sync':
      return execute(tool, operation, 'runBankSync', async () => {
        await runBankSync(input.account_id);
        return { ok: true, account_id: input.account_id ?? null };
      });

    case 'resolve_id': {
      if (!input.id_type || !input.name) {
        return validationFailure(tool, operation, 'getIDByName', 'id_type and name are required.');
      }
      return execute(tool, operation, 'safeResolveIdByName', async () => {
        const resolved = await safeResolveId(input.id_type as (typeof VALID_ID_TYPES)[number], input.name as string);
        if (!resolved.found) {
          return {
            ...resolved,
            note: 'No matching entity found for the supplied name.',
          };
        }
        return resolved;
      });
    }

    case 'server_version':
      return execute(tool, operation, 'getServerVersion', async () => getServerVersion());

    case 'run_import': {
      if (!input.budget_name) {
        return validationFailure(tool, operation, 'runImport', 'budget_name is required.');
      }
      if (!input.actions) {
        return validationFailure(tool, operation, 'runImport', 'actions are required.');
      }

      return execute(tool, operation, 'runImport', async () => {
        const importResult = await withRunImport(
          input.budget_name as string,
          input.actions as DeclarativeAction[],
          async (action) => executeDeclarativeAction(action)
        );
        return {
          ok: true,
          action_count: input.actions?.length ?? 0,
          mode: importResult.mode,
          results: importResult.results,
          warning: importResult.warning ?? null,
          native_error: importResult.native_error ?? null,
        };
      });
    }

    case 'batch_budget_updates': {
      if (!input.actions) {
        return validationFailure(tool, operation, 'batchBudgetUpdates', 'actions are required.');
      }
      return execute(tool, operation, 'batchBudgetUpdates', async () => {
        const results = await withBatchBudgetUpdates(input.actions as DeclarativeAction[], async (action) =>
          executeDeclarativeAction(action)
        );
        return {
          ok: true,
          action_count: input.actions?.length ?? 0,
          results,
        };
      });
    }
  }

  return unknownOperationFailure(tool, operation, SYSTEM_OPERATIONS);
}

const ACCOUNT_OPERATIONS = ['list', 'balance', 'create', 'update', 'close', 'reopen', 'delete'] as const;

async function handleAccount(args: unknown): Promise<CallToolResult> {
  const tool: ToolName = 'account';
  const parsed = AccountArgsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return validationFailure(tool, 'unknown', 'N/A', parsed.error.message);
  }

  const input = parsed.data;
  const operation = normalizeOperation(input.operation);
  if (!ACCOUNT_OPERATIONS.includes(operation as (typeof ACCOUNT_OPERATIONS)[number])) {
    return unknownOperationFailure(tool, operation, ACCOUNT_OPERATIONS);
  }

  switch (operation) {
    case 'list':
      return execute(tool, operation, 'getAccounts', async () => getAccounts());

    case 'balance': {
      if (!input.account_id) {
        return validationFailure(tool, operation, 'getAccountBalance', 'account_id is required.');
      }
      const cutoff = input.cutoff_date ? new Date(input.cutoff_date) : undefined;
      if (cutoff && Number.isNaN(cutoff.getTime())) {
        return validationFailure(tool, operation, 'getAccountBalance', 'cutoff_date must be a valid date.');
      }
      return execute(tool, operation, 'getAccountBalance', async () => {
        const balance = await getAccountBalance(input.account_id as string, cutoff);
        return { account_id: input.account_id, balance };
      });
    }

    case 'create': {
      const accountPayload = input.account;
      if (!accountPayload || typeof accountPayload.name !== 'string' || accountPayload.name.trim() === '') {
        return validationFailure(tool, operation, 'createAccount', 'account.name is required.');
      }
      const accountName = accountPayload.name as string;

      return execute(tool, operation, 'createAccount', async () => {
        const accountId = await createAccount(
          {
            name: accountName,
            type: typeof accountPayload.type === 'string' ? accountPayload.type : undefined,
            offbudget: accountPayload.offbudget === true,
          },
          input.initial_balance
        );

        return {
          account_id: accountId,
        };
      });
    }

    case 'update': {
      if (!input.account_id) {
        return validationFailure(tool, operation, 'updateAccount', 'account_id is required.');
      }
      if (!input.fields) {
        return validationFailure(tool, operation, 'updateAccount', 'fields are required.');
      }

      return execute(tool, operation, 'updateAccount', async () => {
        await updateAccount(input.account_id as string, input.fields as never);
        return { ok: true, account_id: input.account_id };
      });
    }

    case 'close': {
      if (!input.account_id) {
        return validationFailure(tool, operation, 'closeAccount', 'account_id is required.');
      }
      return execute(tool, operation, 'closeAccount', async () => {
        await closeAccount(input.account_id as string, input.transfer_account_id, input.transfer_category_id);
        return { ok: true, account_id: input.account_id };
      });
    }

    case 'reopen': {
      if (!input.account_id) {
        return validationFailure(tool, operation, 'reopenAccount', 'account_id is required.');
      }
      return execute(tool, operation, 'reopenAccount', async () => {
        await reopenAccount(input.account_id as string);
        return { ok: true, account_id: input.account_id };
      });
    }

    case 'delete': {
      if (!input.account_id) {
        return validationFailure(tool, operation, 'deleteAccount', 'account_id is required.');
      }
      return execute(tool, operation, 'deleteAccount', async () => {
        await deleteAccount(input.account_id as string);
        return { ok: true, account_id: input.account_id };
      });
    }
  }

  return unknownOperationFailure(tool, operation, ACCOUNT_OPERATIONS);
}

const TRANSACTION_OPERATIONS = ['list', 'add', 'import', 'update', 'delete'] as const;

async function handleTransaction(args: unknown): Promise<CallToolResult> {
  const tool: ToolName = 'transaction';
  const parsed = TransactionArgsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return validationFailure(tool, 'unknown', 'N/A', parsed.error.message);
  }

  const input = parsed.data;
  const operation = normalizeOperation(input.operation);
  if (!TRANSACTION_OPERATIONS.includes(operation as (typeof TRANSACTION_OPERATIONS)[number])) {
    return unknownOperationFailure(tool, operation, TRANSACTION_OPERATIONS);
  }

  switch (operation) {
    case 'list': {
      if (!input.account_id) {
        return validationFailure(tool, operation, 'getTransactions', 'account_id is required.');
      }
      const dateRange = getDateRange(input.start_date, input.end_date);
      return execute(tool, operation, 'getTransactions', async () =>
        getTransactions(input.account_id as string, dateRange.startDate, dateRange.endDate)
      );
    }

    case 'add': {
      if (!input.account_id) {
        return validationFailure(tool, operation, 'addTransactions', 'account_id is required.');
      }

      const payload = input.transactions ?? (input.data ? [input.data] : undefined);
      if (!payload || payload.length === 0) {
        return validationFailure(tool, operation, 'addTransactions', 'Provide data or transactions.');
      }

      return execute(tool, operation, 'addTransactions', async () => {
        const result = await addTransactions(input.account_id as string, payload as never, {
          learnCategories: input.learn_categories,
          runTransfers: input.run_transfers,
        });

        return {
          account_id: input.account_id,
          added_count: payload.length,
          result,
        };
      });
    }

    case 'import': {
      if (!input.account_id) {
        return validationFailure(tool, operation, 'importTransactions', 'account_id is required.');
      }
      if (!input.transactions || input.transactions.length === 0) {
        return validationFailure(tool, operation, 'importTransactions', 'transactions are required.');
      }

      return execute(tool, operation, 'importTransactions', async () => {
        const result = await importTransactions(input.account_id as string, input.transactions as never, {
          defaultCleared: input.default_cleared,
          dryRun: input.dry_run,
        });

        return {
          account_id: input.account_id,
          imported_count: input.transactions?.length ?? 0,
          result,
        };
      });
    }

    case 'update': {
      if (!input.transaction_id) {
        return validationFailure(tool, operation, 'updateTransaction', 'transaction_id is required.');
      }
      if (!input.data) {
        return validationFailure(tool, operation, 'updateTransaction', 'data is required.');
      }

      return execute(tool, operation, 'updateTransaction', async () => {
        const result = await updateTransaction(input.transaction_id as string, input.data as never);
        return { transaction_id: input.transaction_id, result };
      });
    }

    case 'delete': {
      if (!input.transaction_id) {
        return validationFailure(tool, operation, 'deleteTransaction', 'transaction_id is required.');
      }

      return execute(tool, operation, 'deleteTransaction', async () => {
        const result = await deleteTransaction(input.transaction_id as string);
        return { transaction_id: input.transaction_id, result };
      });
    }
  }

  return unknownOperationFailure(tool, operation, TRANSACTION_OPERATIONS);
}

const BUDGET_OPERATIONS = [
  'months',
  'month',
  'set_amount',
  'set_carryover',
  'hold_for_next_month',
  'reset_hold',
] as const;

async function handleBudget(args: unknown): Promise<CallToolResult> {
  const tool: ToolName = 'budget';
  const parsed = BudgetArgsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return validationFailure(tool, 'unknown', 'N/A', parsed.error.message);
  }

  const input = parsed.data;
  const operation = normalizeOperation(input.operation);
  if (!BUDGET_OPERATIONS.includes(operation as (typeof BUDGET_OPERATIONS)[number])) {
    return unknownOperationFailure(tool, operation, BUDGET_OPERATIONS);
  }

  switch (operation) {
    case 'months':
      return execute(tool, operation, 'getBudgetMonths', async () => getBudgetMonths());

    case 'month': {
      if (!input.month) {
        return validationFailure(tool, operation, 'getBudgetMonth', 'month is required.');
      }
      return execute(tool, operation, 'getBudgetMonth', async () => getBudgetMonth(input.month as string));
    }

    case 'set_amount': {
      if (!input.month || !input.category_id || input.value === undefined) {
        return validationFailure(tool, operation, 'setBudgetAmount', 'month, category_id, and value are required.');
      }
      return execute(tool, operation, 'setBudgetAmount', async () => {
        await setBudgetAmount(input.month as string, input.category_id as string, input.value as number);
        return { ok: true };
      });
    }

    case 'set_carryover': {
      if (!input.month || !input.category_id || input.carryover === undefined) {
        return validationFailure(
          tool,
          operation,
          'setBudgetCarryover',
          'month, category_id, and carryover are required.'
        );
      }
      return execute(tool, operation, 'setBudgetCarryover', async () => {
        await setBudgetCarryover(input.month as string, input.category_id as string, input.carryover as boolean);
        return { ok: true };
      });
    }

    case 'hold_for_next_month': {
      if (!input.month || input.amount === undefined) {
        return validationFailure(tool, operation, 'holdBudgetForNextMonth', 'month and amount are required.');
      }
      return execute(tool, operation, 'holdBudgetForNextMonth', async () => {
        const held = await holdBudgetForNextMonth(input.month as string, input.amount as number);
        return { held };
      });
    }

    case 'reset_hold': {
      if (!input.month) {
        return validationFailure(tool, operation, 'resetBudgetHold', 'month is required.');
      }
      return execute(tool, operation, 'resetBudgetHold', async () => {
        await resetBudgetHold(input.month as string);
        return { ok: true };
      });
    }
  }

  return unknownOperationFailure(tool, operation, BUDGET_OPERATIONS);
}

const CATEGORY_OPERATIONS = [
  'list',
  'groups_list',
  'create',
  'update',
  'delete',
  'group_create',
  'group_update',
  'group_delete',
] as const;

async function handleCategory(args: unknown): Promise<CallToolResult> {
  const tool: ToolName = 'category';
  const parsed = CategoryArgsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return validationFailure(tool, 'unknown', 'N/A', parsed.error.message);
  }

  const input = parsed.data;
  const operation = normalizeOperation(input.operation);
  if (!CATEGORY_OPERATIONS.includes(operation as (typeof CATEGORY_OPERATIONS)[number])) {
    return unknownOperationFailure(tool, operation, CATEGORY_OPERATIONS);
  }

  switch (operation) {
    case 'list':
      return execute(tool, operation, 'getCategories', async () => getCategories());

    case 'groups_list':
      return execute(tool, operation, 'getCategoryGroups', async () => getCategoryGroups());

    case 'create': {
      if (!input.data) {
        return validationFailure(tool, operation, 'createCategory', 'data is required.');
      }
      return execute(tool, operation, 'createCategory', async () => {
        const categoryId = await createCategory(input.data as Record<string, unknown>);
        return { category_id: categoryId };
      });
    }

    case 'update': {
      if (!input.category_id || !input.data) {
        return validationFailure(tool, operation, 'updateCategory', 'category_id and data are required.');
      }
      return execute(tool, operation, 'updateCategory', async () =>
        updateCategory(input.category_id as string, input.data as Record<string, unknown>)
      );
    }

    case 'delete': {
      if (!input.category_id) {
        return validationFailure(tool, operation, 'deleteCategory', 'category_id is required.');
      }
      return execute(tool, operation, 'deleteCategory', async () =>
        deleteCategory(input.category_id as string, input.transfer_category_id)
      );
    }

    case 'group_create': {
      if (!input.data) {
        return validationFailure(tool, operation, 'createCategoryGroup', 'data is required.');
      }
      return execute(tool, operation, 'createCategoryGroup', async () => {
        const groupId = await createCategoryGroup(input.data as Record<string, unknown>);
        return { group_id: groupId };
      });
    }

    case 'group_update': {
      if (!input.group_id || !input.data) {
        return validationFailure(tool, operation, 'updateCategoryGroup', 'group_id and data are required.');
      }
      return execute(tool, operation, 'updateCategoryGroup', async () => {
        await updateCategoryGroup(input.group_id as string, input.data as Record<string, unknown>);
        return { ok: true };
      });
    }

    case 'group_delete': {
      if (!input.group_id) {
        return validationFailure(tool, operation, 'deleteCategoryGroup', 'group_id is required.');
      }
      return execute(tool, operation, 'deleteCategoryGroup', async () => {
        await deleteCategoryGroup(input.group_id as string, input.transfer_category_id);
        return { ok: true };
      });
    }
  }

  return unknownOperationFailure(tool, operation, CATEGORY_OPERATIONS);
}

const PAYEE_OPERATIONS = ['list', 'common_list', 'create', 'update', 'delete', 'merge'] as const;

async function handlePayee(args: unknown): Promise<CallToolResult> {
  const tool: ToolName = 'payee';
  const parsed = PayeeArgsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return validationFailure(tool, 'unknown', 'N/A', parsed.error.message);
  }

  const input = parsed.data;
  const operation = normalizeOperation(input.operation);
  if (!PAYEE_OPERATIONS.includes(operation as (typeof PAYEE_OPERATIONS)[number])) {
    return unknownOperationFailure(tool, operation, PAYEE_OPERATIONS);
  }

  switch (operation) {
    case 'list':
      return execute(tool, operation, 'getPayees', async () => getPayees());

    case 'common_list':
      return execute(tool, operation, 'getCommonPayees', async () => getCommonPayees());

    case 'create': {
      if (!input.data) {
        return validationFailure(tool, operation, 'createPayee', 'data is required.');
      }
      return execute(tool, operation, 'createPayee', async () => {
        const payeeId = await createPayee(input.data as Record<string, unknown>);
        return { payee_id: payeeId };
      });
    }

    case 'update': {
      if (!input.payee_id || !input.data) {
        return validationFailure(tool, operation, 'updatePayee', 'payee_id and data are required.');
      }
      return execute(tool, operation, 'updatePayee', async () => {
        await updatePayee(input.payee_id as string, input.data as Record<string, unknown>);
        return { ok: true };
      });
    }

    case 'delete': {
      if (!input.payee_id) {
        return validationFailure(tool, operation, 'deletePayee', 'payee_id is required.');
      }
      return execute(tool, operation, 'deletePayee', async () => {
        await deletePayee(input.payee_id as string);
        return { ok: true };
      });
    }

    case 'merge': {
      if (!input.target_id || !input.merge_ids || input.merge_ids.length === 0) {
        return validationFailure(tool, operation, 'mergePayees', 'target_id and merge_ids are required.');
      }
      return execute(tool, operation, 'mergePayees', async () => {
        await mergePayees(input.target_id as string, input.merge_ids as string[]);
        return { ok: true };
      });
    }
  }

  return unknownOperationFailure(tool, operation, PAYEE_OPERATIONS);
}

const RULE_OPERATIONS = ['list', 'by_payee', 'create', 'update', 'delete'] as const;

async function handleRule(args: unknown): Promise<CallToolResult> {
  const tool: ToolName = 'rule';
  const parsed = RuleArgsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return validationFailure(tool, 'unknown', 'N/A', parsed.error.message);
  }

  const input = parsed.data;
  const operation = normalizeOperation(input.operation);
  if (!RULE_OPERATIONS.includes(operation as (typeof RULE_OPERATIONS)[number])) {
    return unknownOperationFailure(tool, operation, RULE_OPERATIONS);
  }

  switch (operation) {
    case 'list':
      return execute(tool, operation, 'getRules', async () => getRules());

    case 'by_payee': {
      if (!input.payee_id) {
        return validationFailure(tool, operation, 'getPayeeRules', 'payee_id is required.');
      }
      return execute(tool, operation, 'getPayeeRules', async () => getPayeeRules(input.payee_id as string));
    }

    case 'create': {
      if (!input.data) {
        return validationFailure(tool, operation, 'createRule', 'data is required.');
      }
      return execute(tool, operation, 'createRule', async () => createRule(input.data as Record<string, unknown>));
    }

    case 'update': {
      if (!input.data) {
        return validationFailure(tool, operation, 'updateRule', 'data is required.');
      }
      return execute(tool, operation, 'updateRule', async () => updateRule(input.data as Record<string, unknown>));
    }

    case 'delete': {
      if (!input.rule_id) {
        return validationFailure(tool, operation, 'deleteRule', 'rule_id is required.');
      }
      return execute(tool, operation, 'deleteRule', async () => deleteRule(input.rule_id as string));
    }
  }

  return unknownOperationFailure(tool, operation, RULE_OPERATIONS);
}

const SCHEDULE_OPERATIONS = ['list', 'create', 'update', 'delete'] as const;

async function handleSchedule(args: unknown): Promise<CallToolResult> {
  const tool: ToolName = 'schedule';
  const parsed = ScheduleArgsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return validationFailure(tool, 'unknown', 'N/A', parsed.error.message);
  }

  const input = parsed.data;
  const operation = normalizeOperation(input.operation);
  if (!SCHEDULE_OPERATIONS.includes(operation as (typeof SCHEDULE_OPERATIONS)[number])) {
    return unknownOperationFailure(tool, operation, SCHEDULE_OPERATIONS);
  }

  switch (operation) {
    case 'list':
      return execute(tool, operation, 'getSchedules', async () => getSchedules());

    case 'create': {
      if (!input.data) {
        return validationFailure(tool, operation, 'createSchedule', 'data is required.');
      }
      return execute(tool, operation, 'createSchedule', async () => {
        const scheduleId = await createSchedule(input.data as never);
        return { schedule_id: scheduleId };
      });
    }

    case 'update': {
      if (!input.schedule_id || !input.data) {
        return validationFailure(tool, operation, 'updateSchedule', 'schedule_id and data are required.');
      }
      return execute(tool, operation, 'updateSchedule', async () =>
        updateSchedule(input.schedule_id as string, input.data as never, input.reset_next_date)
      );
    }

    case 'delete': {
      if (!input.schedule_id) {
        return validationFailure(tool, operation, 'deleteSchedule', 'schedule_id is required.');
      }
      return execute(tool, operation, 'deleteSchedule', async () => {
        await deleteSchedule(input.schedule_id as string);
        return { ok: true };
      });
    }
  }

  return unknownOperationFailure(tool, operation, SCHEDULE_OPERATIONS);
}

const ANALYTICS_OPERATIONS = ['monthly_summary', 'spending_by_category', 'balance_history'] as const;

function extractText(result: CallToolResult): string {
  const firstText = result.content.find((item) => item.type === 'text');
  if (!firstText || firstText.type !== 'text') {
    return '';
  }
  return firstText.text;
}

async function handleAnalytics(args: unknown): Promise<CallToolResult> {
  const tool: ToolName = 'analytics';
  const parsed = AnalyticsArgsSchema.safeParse(args ?? {});
  if (!parsed.success) {
    return validationFailure(tool, 'unknown', 'N/A', parsed.error.message);
  }

  const input = parsed.data;
  const operation = normalizeOperation(input.operation);
  if (!ANALYTICS_OPERATIONS.includes(operation as (typeof ANALYTICS_OPERATIONS)[number])) {
    return unknownOperationFailure(tool, operation, ANALYTICS_OPERATIONS);
  }

  switch (operation) {
    case 'monthly_summary': {
      return execute(
        tool,
        operation,
        'analytics.monthly_summary',
        async () => {
          const result = await monthlySummary.handler({
            months: input.months ?? 3,
            accountId: input.account_id,
          });

          if (result.isError) {
            throw new Error(extractText(result) || 'monthly_summary failed');
          }

          return {
            report_markdown: extractText(result),
          };
        },
        'actual-mcp-analytics'
      );
    }

    case 'spending_by_category': {
      return execute(
        tool,
        operation,
        'analytics.spending_by_category',
        async () => {
          const result = await spendingByCategory.handler({
            accountId: input.account_id,
            startDate: input.start_date,
            endDate: input.end_date,
            includeIncome: input.include_income,
          });

          if (result.isError) {
            throw new Error(extractText(result) || 'spending_by_category failed');
          }

          return {
            report_markdown: extractText(result),
          };
        },
        'actual-mcp-analytics'
      );
    }

    case 'balance_history': {
      if (!input.account_id) {
        return validationFailure(tool, operation, 'analytics.balance_history', 'account_id is required.');
      }
      const accountId = input.account_id;

      return execute(
        tool,
        operation,
        'analytics.balance_history',
        async () => {
          const result = await balanceHistory.handler({
            accountId,
            includeOffBudget: input.include_off_budget ?? false,
            months: input.months ?? 3,
          });

          if (result.isError) {
            throw new Error(extractText(result) || 'balance_history failed');
          }

          return {
            report_markdown: extractText(result),
          };
        },
        'actual-mcp-analytics'
      );
    }
  }

  return unknownOperationFailure(tool, operation, ANALYTICS_OPERATIONS);
}

export const consolidatedTools: ConsolidatedTool[] = [
  {
    schema: {
      name: 'system',
      description:
        'Consolidated system operations for budget file selection, synchronization, ID resolution, and transactional workflows.',
      inputSchema: zodToJsonSchema(SystemArgsSchema) as ToolInput,
    },
    handler: handleSystem,
  },
  {
    schema: {
      name: 'account',
      description: 'Consolidated account lifecycle operations including balance lookup and close/reopen semantics.',
      inputSchema: zodToJsonSchema(AccountArgsSchema) as ToolInput,
    },
    handler: handleAccount,
  },
  {
    schema: {
      name: 'transaction',
      description: 'Consolidated transaction listing, add/import, update, and delete operations.',
      inputSchema: zodToJsonSchema(TransactionArgsSchema) as ToolInput,
    },
    handler: handleTransaction,
  },
  {
    schema: {
      name: 'budget',
      description: 'Consolidated budget-month operations, carryover control, and hold/reset flows.',
      inputSchema: zodToJsonSchema(BudgetArgsSchema) as ToolInput,
    },
    handler: handleBudget,
  },
  {
    schema: {
      name: 'category',
      description: 'Consolidated category and category-group CRUD operations.',
      inputSchema: zodToJsonSchema(CategoryArgsSchema) as ToolInput,
    },
    handler: handleCategory,
  },
  {
    schema: {
      name: 'payee',
      description: 'Consolidated payee list/common/create/update/delete/merge operations.',
      inputSchema: zodToJsonSchema(PayeeArgsSchema) as ToolInput,
    },
    handler: handlePayee,
  },
  {
    schema: {
      name: 'rule',
      description: 'Consolidated transaction-rule operations including payee-scoped rule listing.',
      inputSchema: zodToJsonSchema(RuleArgsSchema) as ToolInput,
    },
    handler: handleRule,
  },
  {
    schema: {
      name: 'schedule',
      description: 'Consolidated scheduled-transaction CRUD operations.',
      inputSchema: zodToJsonSchema(ScheduleArgsSchema) as ToolInput,
    },
    handler: handleSchedule,
  },
  {
    schema: {
      name: 'analytics',
      description: 'Derived analytics helpers for monthly summary, spending breakdown, and balance history.',
      inputSchema: zodToJsonSchema(AnalyticsArgsSchema) as ToolInput,
    },
    handler: handleAnalytics,
  },
];
