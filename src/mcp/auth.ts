// Bearer-token verification for the MCP endpoint, backed by the app's own OAuth server.
import type { AuthInfo } from '@modelcontextprotocol/server';
import { oauthDeps } from '../oauth/runtime.js';
import { verifyBearer } from '../oauth/server.js';

/** AuthInfo.extra carries the GitHub login of the signed-in household member. */
export interface McpAuthExtra {
  login: string;
}

export async function verifyAccessToken(_req: Request, bearerToken?: string): Promise<AuthInfo | undefined> {
  try {
    return await verifyBearer(bearerToken, oauthDeps());
  } catch (err) {
    console.error('MCP token verification failed:', (err as Error).message);
    return undefined;
  }
}
