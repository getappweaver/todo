import type { AiDefinition } from '@src/system/ai-definition';

import { TodoToolCallSchema, type TodoToolCall } from './ai/schema';
import { agentInstructions, executeTool, openDb } from './ai/tooling';

export { TodoToolCallSchema, type TodoToolCall } from './ai/schema';
export { buildSystemPrompt } from './ai/prompt';
export { parseTodoToolCalls } from './ai/parse';

export const aiDefinition = {
  toolCallSchema: TodoToolCallSchema,
  skillDescription: 'Todo management via local dm-bot CLI tools.',
  openDb,
  executeTool,
  agentInstructions,
  skillRules: [
    'Wrap tool JSON in single quotes.',
    'Call the Todo list tool before updating or deleting to resolve IDs.',
    'Pass the user request verbatim in the top-level `original_prompt` field on create/update/delete.',
    'Relay the tool result verbatim: inbox confirmation, fallback preview, or direct-apply confirmation.',
    'Never retry a mutating call that returned a draft ID, including an inbox confirmation.',
  ],
} satisfies AiDefinition<
  typeof TodoToolCallSchema,
  TodoToolCall,
  ReturnType<typeof openDb>
>;
