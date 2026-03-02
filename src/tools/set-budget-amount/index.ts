import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { success, errorFromCatch } from '../../utils/response.js';
import { setBudgetAmount } from '../../actual-api.js';
import { formatAmount } from '../../utils.js';
import type { ToolInput } from '../../types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const SetBudgetAmountArgsSchema = z.object({
  month: z
    .string()
    .regex(/^\d{4}-\d{2}$/, 'month must be in YYYY-MM format')
    .describe('Month in YYYY-MM format (e.g., "2026-02")'),
  categoryId: z.string().describe('Category ID to set the budget for'),
  amount: z.number().describe('Budget amount in dollars (e.g., 500.00). Actual stores amounts in cents internally.'),
});

type SetBudgetAmountArgs = z.infer<typeof SetBudgetAmountArgsSchema>;

export const schema = {
  name: 'set-budget-amount',
  description: 'Set the budgeted amount for a specific category in a specific month.',
  inputSchema: zodToJsonSchema(SetBudgetAmountArgsSchema) as ToolInput,
};

export async function handler(args: SetBudgetAmountArgs): Promise<CallToolResult> {
  try {
    const { month, categoryId, amount } = SetBudgetAmountArgsSchema.parse(args);
    // Actual API expects amounts in cents
    const amountInCents = Math.round(amount * 100);
    await setBudgetAmount(month, categoryId, amountInCents);

    return success(`Budget for category ${categoryId} in ${month} set to ${formatAmount(amountInCents)}`);
  } catch (err) {
    return errorFromCatch(err);
  }
}
