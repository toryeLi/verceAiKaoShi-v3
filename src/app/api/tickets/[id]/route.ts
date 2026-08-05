import { NextRequest, NextResponse } from "next/server";

import { getTicketDetail } from "@/lib/repository";
import { runWorkflowAutomation } from "@/lib/ticket-service";

type Context = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: NextRequest, context: Context) {
  try {
    void runWorkflowAutomation().catch((error) => {
      console.error("runWorkflowAutomation failed in ticket detail route", error);
    });
    const { id } = await context.params;
    const item = await getTicketDetail(id);
    if (!item) {
      return NextResponse.json({ message: "工单不存在" }, { status: 404 });
    }
    return NextResponse.json({ item });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取工单详情失败";
    return NextResponse.json({ message }, { status: 500 });
  }
}
