import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { successWithJson, errorFromCatch } from '../../utils/response.js';
import { getBudgetMonth } from '../../actual-api.js';
import { formatAmount } from '../../utils.js';
import type { ToolInput } from '../../types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const GetBudgetMonthArgsSchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/, 'month must be in YYYY-MM format')
    .describe('Month in YYYY-MM format (e.g., "2026-02")'),
});

type GetBudgetMonthArgs = z.infer<typeof GetBudgetMonthArgsSchema>;

export const schema = {
  name: 'get-budget-month',
  description:
    'Get budget details for a specific month, including totals for income, spending, budgeted amounts, and per-category breakdowns.',
  inputSchema: zodToJsonSchema(GetBudgetMonthArgsSchema) as ToolInput,
};

export async function handler(args: GetBudgetMonthArgs): Promise<CallToolResult> {
  try {
    const { month } = GetBudgetMonthArgsSchema.parse(args);
    const data = await getBudgetMonth(month);

    return successWithJson({
      month: data.month,
      toBudget: formatAmount(data.toBudget),
      totalBudgeted: formatAmount(data.totalBudgeted),
      totalIncome: formatAmount(data.totalIncome),
      totalSpent: formatAmount(data.totalSpent),
      totalBalance: formatAmount(data.totalBalance),
      incomeAvailable: formatAmount(data.incomeAvailable),
      lastMonthOverspent: formatAmount(data.lastMonthOverspent),
      fromLastMonth: formatAmount(data.fromLastMonth),
      forNextMonth: formatAmount(data.forNextMonth),
      categoryGroups: data.categoryGroups,
    });
  } catch (err) {
    return errorFromCatch(err);
  }
}
