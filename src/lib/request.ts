import { NextRequest, NextResponse } from "next/server";

import type { Actor } from "@/lib/ticket-service";
import type { UserRole } from "@/types/v3";

export function getActorFromRequest(request: NextRequest): Actor {
  const name = request.headers.get("x-user-name")?.trim() || "演示上报人";
  const role = (request.headers.get("x-user-role")?.trim() || "reporter") as UserRole;
  return { name, role };
}

export function jsonError(message: string, status = 400) {
  return NextResponse.json({ message }, { status });
}
