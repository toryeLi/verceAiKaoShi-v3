import { NextResponse } from "next/server"; import { getTrace } from "@/lib/import-service";
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) { const { id } = await context.params; return NextResponse.json({ trace_id: id, events: await getTrace(id) }); }
