import { NextResponse } from "next/server";

import { listSyncLogs } from "@/lib/repository";
import { runWorkflowAutomation } from "@/lib/ticket-service";

export async function GET() {
  try {
    await runWorkflowAutomation();
    const items = await listSyncLogs(40);
    return NextResponse.json({ items });
  } catch (error) {
    const message = error instanceof Error ? error.message : "加载监控日志失败";
    return NextResponse.json({ message }, { status: 500 });
  }
}
