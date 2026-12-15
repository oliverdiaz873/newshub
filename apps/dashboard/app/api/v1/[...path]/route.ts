import { proxyApiRequest } from '@/shared/api/proxy.server';

/**
 * Same-origin API proxy (Fase 4): browser calls
 * `<dashboard-origin>/api/v1/...`; this handler forwards server-side to the
 * origin configured in API_PROXY_TARGET (see shared/api/proxy.server.ts).
 * Node.js runtime (fetch streaming/body handling), always dynamic.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/**
 * Function duration cap (Fase 6): Vercel Hobby allows/defaults 300 s; the
 * proxy itself aborts upstream calls at 120 s (Render Free cold start is
 * ~1 min), so 180 s leaves margin for our own timeout to fire first and
 * return a clean 504 instead of a platform kill. Waiting on I/O does not
 * consume Active CPU under fluid compute.
 */
export const maxDuration = 180;

type RouteContext = { params: Promise<{ path: string[] }> };

async function handle(request: Request, context: RouteContext): Promise<Response> {
  const { path } = await context.params;
  return proxyApiRequest(request, path);
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  return handle(request, context);
}

export async function POST(request: Request, context: RouteContext): Promise<Response> {
  return handle(request, context);
}

export async function PUT(request: Request, context: RouteContext): Promise<Response> {
  return handle(request, context);
}

export async function PATCH(request: Request, context: RouteContext): Promise<Response> {
  return handle(request, context);
}

export async function DELETE(request: Request, context: RouteContext): Promise<Response> {
  return handle(request, context);
}
