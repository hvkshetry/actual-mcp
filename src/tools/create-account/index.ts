import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { success, errorFromCatch } from '../../utils/response.js';
import { createAccount } from '../../actual-api.js';
import type { ToolInput } from '../../types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const CreateAccountArgsSchema = z.object({
  name: z.string().describe('Account name (e.g., "Checking", "Savings")'),
  type: z.string().optional().describe('Account type (e.g., "checking", "savings", "credit", "investment")'),
  offBudget: z.boolean().optional().default(false).describe('Whether the account is off-budget (default: false)'),
  initialBalance: z
    .number()
    .optional()
    .describe('Initial balance in dollars (e.g., 1000.00). Stored internally in cents.'),
});

type CreateAccountArgs = z.infer<typeof CreateAccountArgsSchema>;

export const schema = {
  name: 'create-account',
  description: 'Create a new account with an optional initial balance.',
  inputSchema: zodToJsonSchema(CreateAccountArgsSchema) as ToolInput,
};

export async function handler(args: CreateAccountArgs): Promise<CallToolResult> {
  try {
    const { name, type, offBudget, initialBalance } = CreateAccountArgsSchema.parse(args);

    const account: { name: string; type?: string; offbudget?: boolean } = { name };
    if (type) account.type = type;
    if (offBudget !== undefined) account.offbudget = offBudget;

    const balanceInCents = initialBalance !== undefined ? Math.round(initialBalance * 100) : undefined;
    const id = await createAccount(account, balanceInCents);

    return success(`Account "${name}" created with ID: ${id}`);
  } catch (err) {
    return errorFromCatch(err);
  }
}
