import type { OAuthResourceContext } from '@cloudflare/workers-oauth-provider';
import { TITLE_MAX_LENGTH } from '@donext/shared';
import {
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  McpServer,
  requireScopes,
  type AuthInfo,
} from '@modelcontextprotocol/server';
import * as z from 'zod';

export const MCP_SCOPES = ['todos:read', 'todos:write'] as const;
export const OAUTH_SCOPES_SUPPORTED = [...MCP_SCOPES, 'offline_access'] as const;

export interface McpAuthProps {
  userId: string;
}

const todoSchema = z.object({
  id: z.string(),
  title: z.string(),
  state: z.enum(['new', 'active', 'pending', 'done']),
  createdAt: z.string(),
});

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
    const handler = createMcpHandler(() => {
      const server = new McpServer({
        name: 'donext',
        version: env.GIT_SHA || 'dev',
      });

      server.registerTool(
        'list_todos',
        {
          title: 'List To-Dos',
          description: 'List all To-Dos on your Do Next board, newest first.',
          outputSchema: z.object({ todos: z.array(todoSchema) }),
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('todos:read'),
        },
        async () => {
          const todos = await store.listTodos();
          return {
            structuredContent: { todos },
            content: [{ type: 'text', text: JSON.stringify({ todos }, null, 2) }],
          };
        },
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
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('todos:write'),
        },
        async ({ title }) => {
          const result = await store.addTodo(title);
          if (!result.ok) {
            return {
              isError: true,
              content: [{ type: 'text', text: result.message }],
            };
          }
          return {
            structuredContent: { todo: result.todo },
            content: [{ type: 'text', text: JSON.stringify({ todo: result.todo }, null, 2) }],
          };
        },
      );

      return server;
    });

    return handler.fetch(request, { authInfo });
  },
};
