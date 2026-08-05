import { NextResponse } from "next/server";

import { getDashboard } from "@/lib/repository";
import { runWorkflowAutomation } from "@/lib/ticket-service";

export async function GET() {
  try {
    void runWorkflowAutomation().catch((error) => {
      console.error("runWorkflowAutomation failed in dashboard route", error);
    });
    const data = await getDashboard();
    return NextResponse.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : "加载看板失败";
    return NextResponse.json({ message }, { status: 500 });
  }
}
