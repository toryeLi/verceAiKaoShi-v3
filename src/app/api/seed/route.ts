import { NextResponse } from "next/server";

import { seedDemoData } from "@/lib/ticket-service";

export async function POST() {
  try {
    const result = await seedDemoData();
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "生成种子数据失败";
    return NextResponse.json({ message }, { status: 500 });
  }
}
