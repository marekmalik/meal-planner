// MCP endpoint: tools behind bearer-token auth.
import { createMcpHandler, withMcpAuth } from 'mcp-handler';
import type { Deps } from '../ops/types.js';
import { verifyAccessToken } from './auth.js';
import { registerTools } from './tools.js';

const instructions =
  "This server plans the household's weekly dinners (by default Thursday and Saturday), emails the plan, and fills the Rohlík shopping cart. " +
  'Always confirm with the user before calling any write tool.';

export function createMcpEndpoint(getDeps: () => Deps): (req: Request) => Promise<Response> {
  const handler = createMcpHandler((server) => registerTools(server, getDeps), {
    serverInfo: { name: 'meal-planner', version: '1.0.0' },
    instructions,
  });
  return withMcpAuth(handler, verifyAccessToken, {
    required: true,
    resourceMetadataPath: '/.well-known/oauth-protected-resource',
  });
}
