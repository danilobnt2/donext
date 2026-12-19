import type { OAuthResourceContext } from '@cloudflare/workers-oauth-provider';
import {
  actionCardSchema,
  CARD_DEDUPE_KEY_MAX_LENGTH,
  CARD_MAX_MUTATIONS_PER_OPTION,
  CARD_MAX_OPTIONS,
  CARD_MESSAGE_MAX_LENGTH,
  CARD_OPTION_LABEL_MAX_LENGTH,
  CARD_STATUSES,
  cardMutationSchema,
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
              .describe(
                'Filter by card status ("open", "applied", "dismissed", "expired", or "all"). Defaults to "open".',
              ),
          }),
          outputSchema: z.object({ cards: z.array(actionCardSchema) }),
          annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('cards:read'),
        },
        async ({ status }) => {
          const cards = await store.listCards(status ?? 'open');
          return {
            structuredContent: { cards },
            content: [{ type: 'text', text: JSON.stringify({ cards }, null, 2) }],
          };
        },
      );

      server.registerTool(
        'draft_card',
        {
          title: 'Draft Action Card',
          description:
            'Propose a single-round predetermined Action Card on the user’s Home screen with 1-tap options that preview and atomically apply 0..N board mutations upon user confirmation.',
          inputSchema: z.object({
            message: z
              .string()
              .describe(
                `Concise prompt shown to the user (1 to ${CARD_MESSAGE_MAX_LENGTH} characters).`,
              ),
            options: z
              .array(
                z.object({
                  id: z
                    .string()
                    .optional()
                    .describe(
                      'Optional short unique option identifier (defaults to opt_1, opt_2, …).',
                    ),
                  label: z
                    .string()
                    .describe(
                      `Crisp button label (1 to ${CARD_OPTION_LABEL_MAX_LENGTH} characters).`,
                    ),
                  mutations: z
                    .array(cardMutationSchema)
                    .max(CARD_MAX_MUTATIONS_PER_OPTION)
                    .optional()
                    .describe(
                      '0..N deterministic board mutations executed atomically if the user picks this option.',
                    ),
                }),
              )
              .min(1)
              .max(CARD_MAX_OPTIONS)
              .describe(`1 to ${CARD_MAX_OPTIONS} deterministic choice buttons.`),
            dedupeKey: z
              .string()
              .optional()
              .describe(
                `Optional key (up to ${CARD_DEDUPE_KEY_MAX_LENGTH} chars); supersedes any open card with the same key.`,
              ),
            expiresAt: z
              .string()
              .optional()
              .describe(
                'Optional ISO-8601 future timestamp after which the card expires automatically.',
              ),
          }),
          outputSchema: z.object({ card: actionCardSchema }),
          annotations: {
            readOnlyHint: false,
            destructiveHint: false,
            idempotentHint: false,
            openWorldHint: false,
          },
          scopeChallenge: requireScopes('cards:write'),
        },
        async (input) => {
          const result = await store.draftCard(input, actor);
          if (!result.ok) {
            return {
              isError: true,
              content: [{ type: 'text', text: result.message }],
            };
          }
          return {
            structuredContent: { card: result.card },
            content: [{ type: 'text', text: JSON.stringify({ card: result.card }, null, 2) }],
          };
        },
      );

      return server;
    });

    return handler.fetch(request, { authInfo });
  },
};
