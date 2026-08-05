import { ensureV3Tables, getRequiredDb } from "@/lib/db";

type Row = Record<string, unknown>;
const CHUNK = 500;

function parseRows(input: string): Row[] {
  try {
    const value = JSON.parse(input);
    if (Array.isArray(value)) return value as Row[];
    if (Array.isArray(value?.rows)) return value.rows as Row[];
  } catch { /* csv fallback */ }
  const lines = input.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map((h) => h.trim());
  return lines.slice(1).map((line) => Object.fromEntries(line.split(",").map((v, i) => [headers[i] ?? `col_${i}`, v.trim()])));
}

export async function createImportTask(fileName: string, content: string) {
  await ensureV3Tables();
  const sql = getRequiredDb();
  const rows = parseRows(content);
  const id = `task_${crypto.randomUUID()}`;
  const trace = `trace_${crypto.randomUUID()}`;
  const batches = Math.max(1, Math.ceil(rows.length / CHUNK));
  await sql.begin(async (tx) => {
    await tx`insert into import_tasks (id,file_name,status,total_rows,total_batches,trace_id) values (${id},${fileName},'PENDING',${rows.length},${batches},${trace})`;
    for (let i = 0; i < batches; i++) {
      const start = i * CHUNK + 1; const end = Math.min(rows.length, (i + 1) * CHUNK);
      const unit = `${id}_unit_${i + 1}`;
      await tx`insert into import_task_batches (id,task_id,unit_id,batch_index,start_row,end_row) values (${crypto.randomUUID()},${id},${unit},${i},${start},${end})`;
      await tx`insert into event_outbox (id,aggregate_id,event_type,payload) values (${crypto.randomUUID()},${id},'ImportBatchCreated',${JSON.stringify({ task_id: id, unit_id: unit, start_row: start, end_row: end, rows: rows.slice(i * CHUNK, (i + 1) * CHUNK) })}::jsonb)`;
    }
    await tx`insert into trace_events (id,trace_id,task_id,event_name,event_status,message) values (${crypto.randomUUID()},${trace},${id},'ImportTaskCreated','success','task created')`;
  });
  void dispatchImportTasks(id).catch((e) => console.error("import worker", e));
  return { task_id: id, trace_id: trace, status: "PENDING", total_rows: rows.length, total_batches: batches };
}

export async function dispatchImportTasks(taskId?: string) {
  await ensureV3Tables(); const sql = getRequiredDb();
  await sql`update event_outbox set status='PENDING', next_retry_at=now() where status='PROCESSING' and created_at < now() - interval '5 minutes'`;
  const events = await (sql<Row[]>`select * from event_outbox where status='PENDING' and next_retry_at <= now() and (${taskId ?? null}::text is null or aggregate_id=${taskId ?? null}) order by created_at limit 20` as unknown as Promise<Row[]>);
  for (const event of events) {
    const payload = event.payload as Row; const unit = String(payload.unit_id); const started = Date.now();
    const claimed = await sql<Row[]>`update event_outbox set status='PROCESSING' where id=${String(event.id)} and status='PENDING' returning id`;
    if (claimed.length === 0) continue;
    try {
    await sql`update import_tasks set status='PROCESSING' where id=${String(event.aggregate_id)} and status='PENDING'`;
    let failed = 0; const rows = Array.isArray(payload.rows) ? payload.rows : [];
    const skuCodes = [...new Set(rows.map((r) => String((r as Row).sku_code ?? (r as Row).sku ?? "")).filter(Boolean))];
    const skuRows = skuCodes.length ? await sql<Row[]>`select sku_code from sku_master where sku_code = any(${sql.array(skuCodes)})` : [];
    const knownSkus = new Set(skuRows.map((r) => String(r.sku_code)));
    const validRows: Row[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] as Row; const sku = String(row.sku_code ?? row.sku ?? "");
      if (!sku || !knownSkus.has(sku)) { failed++; await sql`insert into import_task_errors (id,task_id,unit_id,batch_index,row_number,field_name,raw_value,error_code,error_reason,trace_id) select ${crypto.randomUUID()},${String(event.aggregate_id)},${unit},${Number(payload.batch_index ?? 0)},${Number(payload.start_row ?? 1) + i},'sku_code',${sku},${sku ? 'E002' : 'E001'},${sku ? 'SKU 不存在' : 'SKU 不能为空'},(select trace_id from import_tasks where id=${String(event.aggregate_id)})`; }
      else validRows.push(row);
    }
    for (const row of validRows) {
      const external = String(row.external_order_no ?? row.order_no ?? row.externalCode ?? `${unit}-${validRows.indexOf(row)}`);
      await sql`insert into import_waybills (id,task_id,external_order_no,sku_code,quantity,payload) values (${crypto.randomUUID()},${String(event.aggregate_id)},${external},${String(row.sku_code ?? row.sku)},${Number(row.quantity ?? row.sku_quantity ?? 0)},${JSON.stringify(row)}::jsonb) on conflict (task_id,external_order_no) do update set sku_code=excluded.sku_code, quantity=excluded.quantity, payload=excluded.payload`;
    }
    const success = rows.length - failed; const elapsed = Date.now() - started;
    await sql`update import_task_batches set status='COMPLETED', completed_at=now() where task_id=${String(event.aggregate_id)} and unit_id=${unit}`;
    await sql`update import_tasks set processed_rows=processed_rows+${rows.length}, success_rows=success_rows+${success}, failed_rows=failed_rows+${failed}, completed_batches=completed_batches+1 where id=${String(event.aggregate_id)}`;
    await sql`insert into batch_performance_log (id,task_id,unit_id,batch_index,total_duration_ms,status,trace_id) select ${crypto.randomUUID()},${String(event.aggregate_id)},${unit},${Number(payload.batch_index ?? 0)},${elapsed},'COMPLETED',trace_id from import_tasks where id=${String(event.aggregate_id)} on conflict (task_id,unit_id) do nothing`;
    await sql`update event_outbox set status='SENT',sent_at=now() where id=${String(event.id)}`;
    await sql`insert into trace_events (id,trace_id,task_id,unit_id,event_name,event_status,message) select ${crypto.randomUUID()},trace_id,id,${unit},'ImportBatchSucceeded','success',${`processed ${rows.length} rows`} from import_tasks where id=${String(event.aggregate_id)}`;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await sql`update event_outbox set status=case when retry_count + 1 >= 3 then 'DEAD' else 'PENDING' end, retry_count=retry_count+1, next_retry_at=now() + ((retry_count + 1) * interval '10 seconds') where id=${String(event.id)}`;
      await sql`update import_task_batches set status=case when retry_count + 1 >= 3 then 'FAILED' else 'PENDING' end, retry_count=retry_count+1 where task_id=${String(event.aggregate_id)} and unit_id=${unit}`;
      await sql`insert into trace_events (id,trace_id,task_id,unit_id,event_name,event_status,message) select ${crypto.randomUUID()},trace_id,id,${unit},'ImportBatchFailed','failed',${message.slice(0, 500)} from import_tasks where id=${String(event.aggregate_id)}`;
    }
  }
  await sql`update import_tasks set status=case when completed_batches>=total_batches and failed_rows>0 then 'PARTIAL_SUCCESS' when completed_batches>=total_batches then 'COMPLETED' else status end, completed_at=case when completed_batches>=total_batches then now() else completed_at end where id=${taskId ?? ''}`;
}

export async function getImportTask(id: string) { await ensureV3Tables(); const sql = getRequiredDb(); const rows = await sql<Row[]>`select * from import_tasks where id=${id}`; return rows[0] ?? null; }
export async function getImportErrors(id: string, options: { batch?: number; errorCode?: string; page: number; pageSize: number }) {
  await ensureV3Tables(); const sql = getRequiredDb(); const offset = (options.page - 1) * options.pageSize;
  const items = await sql<Row[]>`select * from import_task_errors where task_id=${id} and (${options.batch ?? null}::int is null or batch_index=${options.batch ?? null}) and (${options.errorCode ?? null}::text is null or error_code=${options.errorCode ?? null}) order by row_number limit ${options.pageSize} offset ${offset}`;
  const count = await sql<Array<{ count: string }>>`select count(*)::text count from import_task_errors where task_id=${id} and (${options.batch ?? null}::int is null or batch_index=${options.batch ?? null}) and (${options.errorCode ?? null}::text is null or error_code=${options.errorCode ?? null})`;
  return { items, total: Number(count[0]?.count ?? 0), page: options.page, page_size: options.pageSize };
}
export async function getImportBatches(id: string) { await ensureV3Tables(); const sql = getRequiredDb(); return sql<Row[]>`select b.*,p.parse_duration_ms,p.rule_duration_ms,p.validate_duration_ms,p.insert_duration_ms,p.total_duration_ms from import_task_batches b left join batch_performance_log p on p.task_id=b.task_id and p.unit_id=b.unit_id where b.task_id=${id} order by b.batch_index`; }
export async function getTrace(id: string) { await ensureV3Tables(); const sql = getRequiredDb(); return sql<Row[]>`select * from trace_events where trace_id=${id} order by occurred_at`; }
