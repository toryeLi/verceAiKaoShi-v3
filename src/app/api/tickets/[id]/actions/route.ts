import { NextRequest, NextResponse } from "next/server";

import { getActorFromRequest, jsonError } from "@/lib/request";
import { actOnTicket } from "@/lib/ticket-service";
import type { ResolutionType } from "@/types/v3";

type Context = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: NextRequest, context: Context) {
  const { id } = await context.params;
  return NextResponse.json({
    ok: true,
    ticketId: id,
    endpoint: `/api/tickets/${id}/actions`,
    method: "POST",
    requiredBody: {
      action: "approve | reject | resubmit | fast_release",
      actionKey: "string",
      expectedVersion: "number",
      comment: "string (optional)",
      resolutionType: "ResolutionType | null (optional)",
    },
    message: "该接口用于提交工单动作，请使用 POST 访问。",
  });
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      Allow: "GET, POST, OPTIONS",
    },
  });
}

export async function POST(request: NextRequest, context: Context) {
  try {
    const { id } = await context.params;
    const body = (await request.json()) as {
      action?: "approve" | "reject" | "resubmit" | "fast_release";
      comment?: string;
      expectedVersion?: number;
      resolutionType?: ResolutionType | null;
      actionKey?: string;
    };

    if (!body.action) {
      return jsonError("缺少 action。");
    }
    if (!body.actionKey?.trim()) {
      return jsonError("缺少 actionKey。");
    }
    if (typeof body.expectedVersion !== "number") {
      return jsonError("缺少 expectedVersion。");
    }

    const actor = getActorFromRequest(request);
    const item = await actOnTicket({
      ticketId: id,
      action: body.action,
      comment: body.comment ?? "",
      expectedVersion: body.expectedVersion,
      resolutionType: body.resolutionType ?? null,
      actor,
      actionKey: body.actionKey,
    });

    return NextResponse.json({ item });
  } catch (error) {
    const message = error instanceof Error ? error.message : "工单动作执行失败";
    return NextResponse.json({ message }, { status: 500 });
  }
}
