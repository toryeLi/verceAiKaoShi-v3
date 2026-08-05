import { NextResponse } from "next/server";
import { createImportTask, dispatchImportTasks } from "@/lib/import-service";

export async function POST(request: Request) {
  try {
    const contentType = request.headers.get("content-type") ?? "";
    let fileName = "import.json"; let content = "";
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData(); const file = form.get("file");
      if (!(file instanceof File)) return NextResponse.json({ message: "file is required" }, { status: 400 });
      fileName = file.name; content = await file.text();
    } else { const body = await request.json(); fileName = String(body.file_name ?? fileName); content = typeof body.content === "string" ? body.content : JSON.stringify(body.rows ?? []); }
    return NextResponse.json(await createImportTask(fileName, content), { status: 202 });
  } catch (error) { return NextResponse.json({ message: error instanceof Error ? error.message : "import failed" }, { status: 500 }); }
}

export async function PUT() { try { await dispatchImportTasks(); return NextResponse.json({ ok: true }); } catch (error) { return NextResponse.json({ message: String(error) }, { status: 500 }); } }
