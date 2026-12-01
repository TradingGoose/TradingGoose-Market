import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createAdminMcpServer } from "@/lib/admin/agent-mcp-tools";
import { getMarketRuntimeConfig } from "@/lib/environment";
import { authenticateAdminMcp } from "@/lib/market-api/core/access";
import { getMarketRouteDescriptorByTemplate } from "@/lib/market-api/core/manifest";
import { marketMethodNotAllowed } from "@/lib/market-api/core/method-guards";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const descriptor = getMarketRouteDescriptorByTemplate("/api/admin/agent-mcp");

function rejectForeignOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (origin !== null && origin !== getMarketRuntimeConfig().appUrl) {
    return new Response(null, { status: 403 });
  }
}

export async function POST(request: Request) {
  const forbidden = rejectForeignOrigin(request);
  if (forbidden) return forbidden;
  const run = await authenticateAdminMcp(request);
  if (run instanceof Response) return run;

  const server = createAdminMcpServer(run);
  const transport = new WebStandardStreamableHTTPServerTransport({
    enableJsonResponse: true,
    sessionIdGenerator: undefined
  });
  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}

function reject(request: Request) {
  return rejectForeignOrigin(request) ?? marketMethodNotAllowed(descriptor, request.method);
}

export const GET = reject;
export const HEAD = reject;
export const PUT = reject;
export const PATCH = reject;
export const DELETE = reject;
export const OPTIONS = reject;
