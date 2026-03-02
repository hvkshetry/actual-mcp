import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { successWithJson, errorFromCatch } from '../../utils/response.js';
import { getSchedules } from '../../actual-api.js';
import type { ToolInput } from '../../types.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

const GetSchedulesArgsSchema = z.object({});

export const schema = {
  name: 'get-schedules',
  description: 'Get all scheduled/recurring transactions.',
  inputSchema: zodToJsonSchema(GetSchedulesArgsSchema) as ToolInput,
};

export async function handler(): Promise<CallToolResult> {
  try {
    const schedules = await getSchedules();
    return successWithJson(schedules);
  } catch (err) {
    return errorFromCatch(err);
  }
}
