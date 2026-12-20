import type { OAuthResourceContext } from '@cloudflare/workers-oauth-provider';
import {
  actionCardSchema,
  CARD_STATUSES,
  draftCardInputSchema,
  TITLE_MAX_LENGTH,
  todoSchema,
} from '@donext/shared';
import {
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  McpServer,
  requireScopes,
  type AuthInfo,
} from '@modelcontextprotocol/server';
import * as z from 'zod';

export const MCP_SCOPES = ['todos:read', 'todos:write', 'cards:read', 'cards:write'] as const;
export const OAUTH_SCOPES_SUPPORTED = [...MCP_SCOPES, 'offline_access'] as const;

export interface McpAuthProps {
  userId: string;
  actor?: string;
}

const READ_ANNOTATIONS = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const WRITE_ANNOTATIONS = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
} as const;

function toolResult<T extends Record<string, unknown>>(structuredContent: T) {
  return {
    structuredContent,
    content: [{ type: 'text' as const, text: JSON.stringify(structuredContent, null, 2) }],
  };
}

function toolError(text: string) {
  return { isError: true, content: [{ type: 'text' as const, text }] };
}

export const mcpApiHandler = {
  fetch(request: Request, env: Env, rawCtx: ExecutionContext): Promise<Response> {
    const ctx = rawCtx as OAuthResourceContext<McpAuthProps>;
    const resource = new URL(ctx.auth.audience);
    const authInfo: AuthInfo = {
      token: ctx.auth.token,
      clientId: ctx.auth.clientId ?? '',
      scopes: ctx.auth.scope,
      ...(ctx.auth.expiresAt !== undefined ? { expiresAt: ctx.auth.expiresAt } : {}),
      resource,
      resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
      extra: { userId: ctx.props.userId },
    };

    const store = env.USER_STORE.getByName(ctx.props.userId);
    const actor = ctx.props.actor || ctx.auth.clientId || 'mcp';
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: 'donext', version: env.GIT_SHA || 'dev' });

      server.registerTool(
        'list_todos',
        {
          title: 'List To-Dos',
          description: 'List all To-Dos on your Do Next board, newest first.',
          outputSchema: z.object({ todos: z.array(todoSchema) }),
          annotations: READ_ANNOTATIONS,
          scopeChallenge: requireScopes('todos:read'),
        },
        async () => toolResult({ todos: await store.listTodos() }),
      );

      server.registerTool(
        'add_todo',
        {
          title: 'Add To-Do',
          description:
            'Add a new To-Do (an outcome to reach) to your Do Next board in state "new".',
          inputSchema: z.object({
            title: z.string().describe(`To-Do title (1 to ${TITLE_MAX_LENGTH} characters).`),
          }),
          outputSchema: z.object({ todo: todoSchema }),
          annotations: WRITE_ANNOTATIONS,
          scopeChallenge: requireScopes('todos:write'),
        },
        async ({ title }) => {
          const result = await store.addTodo(title);
          return result.ok ? toolResult({ todo: result.todo }) : toolError(result.message);
        },
      );

      server.registerTool(
        'list_cards',
        {
          title: 'List Action Cards',
          description:
            'List Action Cards on your Do Next Home screen, newest first (defaults to open cards).',
          inputSchema: z.object({
            status: z
              .enum([...CARD_STATUSES, 'all'])
              .optional()
              .describe('Filter by status ("open", "applied", "dismissed", "expired", or "all").'),
          }),
          outputSchema: z.object({ cards: z.array(actionCardSchema) }),
          annotations: READ_ANNOTATIONS,
          scopeChallenge: requireScopes('cards:read'),
        },
        async ({ status }) => toolResult({ cards: await store.listCards(status ?? 'open') }),
      );

      server.registerTool(
        'draft_card',
        {
          title: 'Draft Action Card',
          description:
            'Propose a single-round predetermined Action Card on the user’s Home screen with 1-tap options that preview and atomically apply 0..N board mutations upon user confirmation.',
          inputSchema: draftCardInputSchema,
          outputSchema: z.object({ card: actionCardSchema }),
          annotations: WRITE_ANNOTATIONS,
          scopeChallenge: requireScopes('cards:write'),
        },
        async (input) => {
          const result = await store.draftCard(input, actor);
          return result.ok ? toolResult({ card: result.card }) : toolError(result.message);
        },
      );

      return server;
    });

    return handler.fetch(request, { authInfo });
  },
};
