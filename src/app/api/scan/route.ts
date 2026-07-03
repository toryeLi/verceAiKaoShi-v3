import { NextRequest, NextResponse } from "next/server";

import { jsonError } from "@/lib/request";
import { submitQcScan } from "@/lib/ticket-service";

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as {
      externalCode?: string;
      batchCode?: string;
      skuCode?: string;
      expectedQuantity?: number;
      scannedQuantity?: number;
      damageLevel?: number;
      specMatch?: boolean;
      labelMatch?: boolean;
      operatorName?: string;
      deviceCode?: string;
    };

    if (!body.externalCode?.trim()) {
      return jsonError("运单号不能为空。");
    }
    if (!body.batchCode?.trim()) {
      return jsonError("批次号不能为空。");
    }
    if (!body.skuCode?.trim()) {
      return jsonError("SKU 不能为空。");
    }

    const result = await submitQcScan({
      externalCode: body.externalCode,
      batchCode: body.batchCode,
      skuCode: body.skuCode,
      expectedQuantity: Number(body.expectedQuantity ?? 0),
      scannedQuantity: Number(body.scannedQuantity ?? 0),
      damageLevel: Number(body.damageLevel ?? 0),
      specMatch: Boolean(body.specMatch),
      labelMatch: Boolean(body.labelMatch),
      operatorName: body.operatorName?.trim() || "扫描员A",
      deviceCode: body.deviceCode?.trim() || "PDA-01",
    });

    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "提交扫描失败";
    return NextResponse.json({ message }, { status: 500 });
  }
}
