import { NextRequest, NextResponse } from "next/server";

import { listTickets } from "@/lib/repository";
import { getActorFromRequest, jsonError } from "@/lib/request";
import { createLogisticsTicket, runWorkflowAutomation } from "@/lib/ticket-service";

export async function GET(request: NextRequest) {
  try {
    void runWorkflowAutomation().catch((error) => {
      console.error("runWorkflowAutomation failed in ticket list route", error);
    });
    const { searchParams } = new URL(request.url);
    const data = await listTickets({
      page: Number(searchParams.get("page") ?? "1"),
      pageSize: Number(searchParams.get("pageSize") ?? "12"),
      keyword: searchParams.get("keyword") ?? "",
      status: searchParams.get("status") ?? "",
      sourceKind: searchParams.get("sourceKind") ?? "",
    });
    return NextResponse.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取工单列表失败";
    return NextResponse.json({ message }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      externalCode?: string;
      exceptionType?: string;
      amount?: number;
      description?: string;
    };
    if (!body.externalCode?.trim()) {
      return jsonError("运单号不能为空。");
    }
    if (!body.exceptionType?.trim()) {
      return jsonError("异常类型不能为空。");
    }

    const actor = getActorFromRequest(request);
    const ticket = await createLogisticsTicket({
      externalCode: body.externalCode,
      exceptionType: body.exceptionType,
      amount: Number(body.amount ?? 0),
      description: body.description ?? "",
      actor,
    });

    return NextResponse.json({ item: ticket });
  } catch (error) {
    const message = error instanceof Error ? error.message : "创建物流异常工单失败";
    return NextResponse.json({ message }, { status: 500 });
  }
}
