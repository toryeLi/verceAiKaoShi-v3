import { NextResponse } from "next/server"; import { getImportBatches } from "@/lib/import-service";
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) { const { id } = await context.params; return NextResponse.json({ items: await getImportBatches(id) }); }
