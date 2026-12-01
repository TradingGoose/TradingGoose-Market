import { uploadEntityIcon } from "@/lib/admin/entity-icons";
import { createSystemAdminRoutePolicy } from "@/lib/market-api/core/entity-route";

export const runtime = "nodejs";
const routePolicy = createSystemAdminRoutePolicy("/api/uploads/currency-icon");

export async function POST(request: Request) {
  const auth = await routePolicy.authorize(request);
  if (auth.error) return auth.error;
  return uploadEntityIcon(request, "currency");
}

export const OPTIONS = routePolicy.options;
export const GET = routePolicy.get;
export const HEAD = routePolicy.rejectHead;
export const PUT = routePolicy.put;
export const PATCH = routePolicy.patch;
export const DELETE = routePolicy.delete;
