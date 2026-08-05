import { NextResponse } from "next/server";
import { getImportErrors, getImportTask } from "@/lib/import-service";
export async function GET(_: Request, context: { params: Promise<{ id: string }> }) { const { id } = await context.params; const task = await getImportTask(id); if (!task) return NextResponse.json({ message: "not found" }, { status: 404 }); return NextResponse.json(task); }
