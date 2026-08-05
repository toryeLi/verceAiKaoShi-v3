import { NextResponse } from "next/server";
import { ensureV3Tables, getRequiredDb } from "@/lib/db";
export async function GET() {
  await ensureV3Tables(); const sql = getRequiredDb();
  const rows = await sql<Array<{ status: string; count: string }>>`select status,count(*)::text from import_tasks group by status`;
  const perf = await sql<Array<{ avg_ms: string; p99_ms: string }>>`select coalesce(avg(total_duration_ms),0)::text avg_ms, coalesce(percentile_cont(0.99) within group(order by total_duration_ms),0)::text p99_ms from batch_performance_log`;
  return NextResponse.json({ tasks_by_status: Object.fromEntries(rows.map((r) => [r.status, Number(r.count)])), throughput_rows_per_second: Number(perf[0]?.avg_ms ?? 0) > 0 ? Math.round(500 / (Number(perf[0].avg_ms) / 1000)) : 0, batch_latency_p99_ms: Number(perf[0]?.p99_ms ?? 0) });
}
