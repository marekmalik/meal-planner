// All OAuth endpoints; vercel.json rewrites the public paths to /api/oauth?op=<op>.
import { oauthDeps } from '../src/oauth/runtime.js';
import { handleOAuth } from '../src/oauth/server.js';

async function handler(req: Request): Promise<Response> {
  const op = new URL(req.url).searchParams.get('op') ?? '';
  try {
    return await handleOAuth(req, op, oauthDeps());
  } catch (err) {
    console.error('OAuth error:', (err as Error).message);
    return new Response(JSON.stringify({ error: 'server_error' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
}

export { handler as GET, handler as POST, handler as OPTIONS };
