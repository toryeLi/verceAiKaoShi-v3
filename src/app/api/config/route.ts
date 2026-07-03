import { NextRequest, NextResponse } from "next/server";

import { getWorkflowConfig, listQcRules, updateWorkflowConfig } from "@/lib/repository";
import { jsonError } from "@/lib/request";
import type { WorkflowConfig } from "@/types/v3";

export async function GET() {
  try {
    const config = await getWorkflowConfig();
    const qcRules = await listQcRules();
    return NextResponse.json({ config, qcRules });
  } catch (error) {
    const message = error instanceof Error ? error.message : "读取配置失败";
    return NextResponse.json({ message }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const body = (await request.json()) as WorkflowConfig;
    if (!body || typeof body !== "object") {
      return jsonError("配置格式错误。");
    }
    const config = await updateWorkflowConfig(body);
    return NextResponse.json({ config });
  } catch (error) {
    const message = error instanceof Error ? error.message : "更新配置失败";
    return NextResponse.json({ message }, { status: 500 });
  }
}
