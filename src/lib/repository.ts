import { ensureV3Tables, getRequiredDb } from "@/lib/db";
import type {
  ApprovalRecord,
  CompensationRecord,
  DashboardPayload,
  InventoryEvent,
  QcRule,
  ScanRecord,
  SyncLog,
  TicketDetailPayload,
  UserRole,
  V2WaybillSnapshot,
  V3Ticket,
  WorkflowConfig,
} from "@/types/v3";

const WORKFLOW_CONFIG_CACHE_TTL_MS = 60_000;
const QC_RULES_CACHE_TTL_MS = 60_000;
const DEFAULT_WORKFLOW_CONFIG: WorkflowConfig = {
  approvalAmountThresholdLevel2: 1200,
  level1TimeoutMinutes: 120,
  level2TimeoutMinutes: 240,
  maxResubmitCount: 2,
  qcDefaultHoldTimeoutMinutes: 45,
  v2SyncPageSize: 50,
  v2RequestTimeoutMs: 5000,
  v2RetryTimes: 2,
};

declare global {
  var __v3_workflow_config_cache__:
    | {
        value: WorkflowConfig;
        expiresAt: number;
      }
    | undefined;
  var __v3_workflow_config_pending__: Promise<WorkflowConfig> | undefined;
  var __v3_qc_rules_cache__:
    | {
        value: QcRule[];
        expiresAt: number;
      }
    | undefined;
  var __v3_qc_rules_pending__: Promise<QcRule[]> | undefined;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  if (value && typeof value === "object") {
    return value as T;
  }
  return fallback;
}

export function mapTicket(row: Record<string, unknown>): V3Ticket {
  return {
    id: String(row.id),
    externalCode: String(row.external_code),
    sourceKind: row.source_kind as V3Ticket["sourceKind"],
    exceptionType: row.exception_type as V3Ticket["exceptionType"],
    exceptionSubtype: String(row.exception_subtype ?? ""),
    severity: row.severity as V3Ticket["severity"],
    status: row.status as V3Ticket["status"],
    holdStatus: row.hold_status as V3Ticket["holdStatus"],
    reporterName: String(row.reporter_name),
    reporterRole: row.reporter_role as UserRole,
    currentApproverRole: (row.current_approver_role as UserRole | null) ?? null,
    amount: Number(row.amount ?? 0),
    description: String(row.description ?? ""),
    decision: String(row.decision ?? ""),
    resolutionType: (row.resolution_type as V3Ticket["resolutionType"]) ?? null,
    resubmitCount: Number(row.resubmit_count ?? 0),
    maxResubmitCount: Number(row.max_resubmit_count ?? 0),
    version: Number(row.version ?? 1),
    sourceRequestId: String(row.source_request_id ?? ""),
    relatedScanKey: row.related_scan_key ? String(row.related_scan_key) : null,
    snapshotSyncMode: row.snapshot_sync_mode as V3Ticket["snapshotSyncMode"],
    snapshotSyncedAt: row.snapshot_synced_at ? String(row.snapshot_synced_at) : null,
    slaDueAt: row.sla_due_at ? String(row.sla_due_at) : null,
    holdDueAt: row.hold_due_at ? String(row.hold_due_at) : null,
    executedAt: row.executed_at ? String(row.executed_at) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapSnapshot(row: Record<string, unknown> | undefined | null): V2WaybillSnapshot | null {
  if (!row) {
    return null;
  }

  const payload = parseJson<Partial<V2WaybillSnapshot>>(row.payload, {});
  const sourceUpdatedAt =
    row.source_updated_at ? String(row.source_updated_at) : (payload.sourceUpdatedAt ?? payload.submittedAt);
  const syncedAt = row.synced_at ? String(row.synced_at) : payload.syncedAt;

  return {
    externalCode: String(row.external_code),
    senderStore: String(row.sender_store ?? ""),
    senderName: String(row.sender_name ?? ""),
    senderPhone: String(row.sender_phone ?? ""),
    senderAddress: String(row.sender_address ?? ""),
    receiverStore: String(row.receiver_store ?? ""),
    receiverName: String(row.receiver_name ?? ""),
    receiverPhone: String(row.receiver_phone ?? ""),
    receiverAddress: String(row.receiver_address ?? ""),
    amount: Number(row.amount ?? 0),
    waybillStatus: String(row.waybill_status ?? "imported"),
    sourceUpdatedAt,
    skuCode: String(row.sku_code ?? ""),
    skuName: String(row.sku_name ?? ""),
    skuQuantity: Number(row.sku_quantity ?? 0),
    skuSpec: String(row.sku_spec ?? ""),
    note: String(row.note ?? ""),
    syncedAt,
    submittedAt: payload.submittedAt ?? sourceUpdatedAt,
    createdAt: payload.createdAt,
  };
}

export async function getWorkflowConfig() {
  const cached = global.__v3_workflow_config_cache__;
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (global.__v3_workflow_config_pending__) {
    return global.__v3_workflow_config_pending__;
  }

  global.__v3_workflow_config_pending__ = (async () => {
  await ensureV3Tables();
  const sql = getRequiredDb();
  const rows = await sql<Record<string, unknown>[]>`
    select config
    from v3_system_config
    where id = 'default'
  `;
    const value = parseJson<WorkflowConfig>(rows[0]?.config, DEFAULT_WORKFLOW_CONFIG);
    global.__v3_workflow_config_cache__ = {
      value,
      expiresAt: Date.now() + WORKFLOW_CONFIG_CACHE_TTL_MS,
    };
    return value;
  })();

  try {
    return await global.__v3_workflow_config_pending__;
  } finally {
    global.__v3_workflow_config_pending__ = undefined;
  }
}

export async function updateWorkflowConfig(config: WorkflowConfig) {
  await ensureV3Tables();
  const sql = getRequiredDb();
  await sql`
    update v3_system_config
    set config = ${JSON.stringify(config)}::jsonb,
        updated_at = now()
    where id = 'default'
  `;
  global.__v3_workflow_config_cache__ = {
    value: config,
    expiresAt: Date.now() + WORKFLOW_CONFIG_CACHE_TTL_MS,
  };
  return config;
}

export async function listQcRules() {
  const cached = global.__v3_qc_rules_cache__;
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  if (global.__v3_qc_rules_pending__) {
    return global.__v3_qc_rules_pending__;
  }

  global.__v3_qc_rules_pending__ = (async () => {
  await ensureV3Tables();
  const sql = getRequiredDb();
  const rows = await sql<Record<string, unknown>[]>`
    select *
    from v3_qc_rules
    order by updated_at desc, id asc
  `;
    const value = rows.map(
      (row): QcRule => ({
        id: String(row.id),
        name: String(row.name),
        subtype: row.subtype as QcRule["subtype"],
        severity: row.severity as QcRule["severity"],
        autoCreateTicket: Boolean(row.auto_create_ticket),
        directToLevel2: Boolean(row.direct_to_level2),
        quantityDiffThreshold: Number(row.quantity_diff_threshold ?? 0),
        damageLevelThreshold: Number(row.damage_level_threshold ?? 0),
        requireSpecMatch: Boolean(row.require_spec_match),
        requireLabelMatch: Boolean(row.require_label_match),
        holdTimeoutMinutes: Number(row.hold_timeout_minutes ?? 0),
        enabled: Boolean(row.enabled),
        updatedAt: String(row.updated_at),
      }),
    );
    global.__v3_qc_rules_cache__ = {
      value,
      expiresAt: Date.now() + QC_RULES_CACHE_TTL_MS,
    };
    return value;
  })();

  try {
    return await global.__v3_qc_rules_pending__;
  } finally {
    global.__v3_qc_rules_pending__ = undefined;
  }
}

export async function saveSnapshot(snapshot: V2WaybillSnapshot) {
  await ensureV3Tables();
  const sql = getRequiredDb();
  await sql`
    insert into v3_waybill_snapshots (
      external_code,
      sender_store,
      sender_name,
      sender_phone,
      sender_address,
      receiver_store,
      receiver_name,
      receiver_phone,
      receiver_address,
      amount,
      waybill_status,
      sku_code,
      sku_name,
      sku_quantity,
      sku_spec,
      note,
      source_updated_at,
      synced_at,
      payload
    )
    values (
      ${snapshot.externalCode},
      ${snapshot.senderStore},
      ${snapshot.senderName},
      ${snapshot.senderPhone},
      ${snapshot.senderAddress},
      ${snapshot.receiverStore},
      ${snapshot.receiverName},
      ${snapshot.receiverPhone},
      ${snapshot.receiverAddress},
      ${snapshot.amount},
      ${snapshot.waybillStatus},
      ${snapshot.skuCode},
      ${snapshot.skuName},
      ${snapshot.skuQuantity},
      ${snapshot.skuSpec},
      ${snapshot.note},
      ${snapshot.sourceUpdatedAt ?? snapshot.submittedAt ?? null},
      now(),
      ${JSON.stringify(snapshot)}::jsonb
    )
    on conflict (external_code) do update
    set sender_store = excluded.sender_store,
        sender_name = excluded.sender_name,
        sender_phone = excluded.sender_phone,
        sender_address = excluded.sender_address,
        receiver_store = excluded.receiver_store,
        receiver_name = excluded.receiver_name,
        receiver_phone = excluded.receiver_phone,
        receiver_address = excluded.receiver_address,
        amount = excluded.amount,
        waybill_status = excluded.waybill_status,
        sku_code = excluded.sku_code,
        sku_name = excluded.sku_name,
        sku_quantity = excluded.sku_quantity,
        sku_spec = excluded.sku_spec,
        note = excluded.note,
        source_updated_at = excluded.source_updated_at,
        synced_at = now(),
        payload = excluded.payload
  `;
}

export async function getSnapshot(externalCode: string) {
  await ensureV3Tables();
  const sql = getRequiredDb();
  const rows = await sql<Record<string, unknown>[]>`
    select *
    from v3_waybill_snapshots
    where external_code = ${externalCode}
  `;
  return mapSnapshot(rows[0]);
}

export async function saveSyncLog(input: Omit<SyncLog, "id" | "createdAt">) {
  await ensureV3Tables();
  const sql = getRequiredDb();
  await sql`
    insert into v3_sync_logs (
      id,
      request_id,
      endpoint,
      request_summary,
      response_status,
      duration_ms,
      success,
      error_message
    )
    values (
      ${crypto.randomUUID()},
      ${input.requestId},
      ${input.endpoint},
      ${JSON.stringify(input.requestSummary)}::jsonb,
      ${input.responseStatus},
      ${input.durationMs},
      ${input.success},
      ${input.errorMessage}
    )
    on conflict (request_id) do nothing
  `;
}

export async function listSyncLogs(limit = 20) {
  await ensureV3Tables();
  const sql = getRequiredDb();
  const rows = await sql<Record<string, unknown>[]>`
    select *
    from v3_sync_logs
    order by created_at desc
    limit ${limit}
  `;
  return rows.map(
    (row): SyncLog => ({
      id: String(row.id),
      requestId: String(row.request_id),
      endpoint: String(row.endpoint),
      requestSummary: JSON.stringify(row.request_summary ?? {}),
      responseStatus: row.response_status === null ? null : Number(row.response_status),
      durationMs: Number(row.duration_ms ?? 0),
      success: Boolean(row.success),
      errorMessage: String(row.error_message ?? ""),
      createdAt: String(row.created_at),
    }),
  );
}

export async function listTickets(params: {
  page?: number;
  pageSize?: number;
  keyword?: string;
  status?: string;
  sourceKind?: string;
}) {
  await ensureV3Tables();
  const sql = getRequiredDb();

  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, params.pageSize ?? 12));
  const offset = (page - 1) * pageSize;
  const keyword = params.keyword?.trim() ?? "";
  const likeKeyword = `%${keyword}%`;

  let items: Record<string, unknown>[] = [];
  let countRows: Array<{ count: string }> = [];

  if (keyword && params.status && params.sourceKind) {
    [items, countRows] = await Promise.all([
      sql<Record<string, unknown>[]>`
        select *
        from v3_exception_tickets
        where status = ${params.status}
          and source_kind = ${params.sourceKind}
          and (
            external_code ilike ${likeKeyword}
            or reporter_name ilike ${likeKeyword}
            or description ilike ${likeKeyword}
          )
        order by created_at desc
        limit ${pageSize}
        offset ${offset}
      `,
      sql<Array<{ count: string }>>`
        select count(*)::text as count
        from v3_exception_tickets
        where status = ${params.status}
          and source_kind = ${params.sourceKind}
          and (
            external_code ilike ${likeKeyword}
            or reporter_name ilike ${likeKeyword}
            or description ilike ${likeKeyword}
          )
      `,
    ]);
  } else if (keyword && params.status) {
    [items, countRows] = await Promise.all([
      sql<Record<string, unknown>[]>`
        select *
        from v3_exception_tickets
        where status = ${params.status}
          and (
            external_code ilike ${likeKeyword}
            or reporter_name ilike ${likeKeyword}
            or description ilike ${likeKeyword}
          )
        order by created_at desc
        limit ${pageSize}
        offset ${offset}
      `,
      sql<Array<{ count: string }>>`
        select count(*)::text as count
        from v3_exception_tickets
        where status = ${params.status}
          and (
            external_code ilike ${likeKeyword}
            or reporter_name ilike ${likeKeyword}
            or description ilike ${likeKeyword}
          )
      `,
    ]);
  } else if (keyword && params.sourceKind) {
    [items, countRows] = await Promise.all([
      sql<Record<string, unknown>[]>`
        select *
        from v3_exception_tickets
        where source_kind = ${params.sourceKind}
          and (
            external_code ilike ${likeKeyword}
            or reporter_name ilike ${likeKeyword}
            or description ilike ${likeKeyword}
          )
        order by created_at desc
        limit ${pageSize}
        offset ${offset}
      `,
      sql<Array<{ count: string }>>`
        select count(*)::text as count
        from v3_exception_tickets
        where source_kind = ${params.sourceKind}
          and (
            external_code ilike ${likeKeyword}
            or reporter_name ilike ${likeKeyword}
            or description ilike ${likeKeyword}
          )
      `,
    ]);
  } else if (params.status && params.sourceKind) {
    [items, countRows] = await Promise.all([
      sql<Record<string, unknown>[]>`
        select *
        from v3_exception_tickets
        where status = ${params.status}
          and source_kind = ${params.sourceKind}
        order by created_at desc
        limit ${pageSize}
        offset ${offset}
      `,
      sql<Array<{ count: string }>>`
        select count(*)::text as count
        from v3_exception_tickets
        where status = ${params.status}
          and source_kind = ${params.sourceKind}
      `,
    ]);
  } else if (keyword) {
    [items, countRows] = await Promise.all([
      sql<Record<string, unknown>[]>`
        select *
        from v3_exception_tickets
        where (
          external_code ilike ${likeKeyword}
          or reporter_name ilike ${likeKeyword}
          or description ilike ${likeKeyword}
        )
        order by created_at desc
        limit ${pageSize}
        offset ${offset}
      `,
      sql<Array<{ count: string }>>`
        select count(*)::text as count
        from v3_exception_tickets
        where (
          external_code ilike ${likeKeyword}
          or reporter_name ilike ${likeKeyword}
          or description ilike ${likeKeyword}
        )
      `,
    ]);
  } else if (params.status) {
    [items, countRows] = await Promise.all([
      sql<Record<string, unknown>[]>`
        select *
        from v3_exception_tickets
        where status = ${params.status}
        order by created_at desc
        limit ${pageSize}
        offset ${offset}
      `,
      sql<Array<{ count: string }>>`
        select count(*)::text as count
        from v3_exception_tickets
        where status = ${params.status}
      `,
    ]);
  } else if (params.sourceKind) {
    [items, countRows] = await Promise.all([
      sql<Record<string, unknown>[]>`
        select *
        from v3_exception_tickets
        where source_kind = ${params.sourceKind}
        order by created_at desc
        limit ${pageSize}
        offset ${offset}
      `,
      sql<Array<{ count: string }>>`
        select count(*)::text as count
        from v3_exception_tickets
        where source_kind = ${params.sourceKind}
      `,
    ]);
  } else {
    [items, countRows] = await Promise.all([
      sql<Record<string, unknown>[]>`
        select *
        from v3_exception_tickets
        order by created_at desc
        limit ${pageSize}
        offset ${offset}
      `,
      sql<Array<{ count: string }>>`
        select count(*)::text as count
        from v3_exception_tickets
      `,
    ]);
  }

  return {
    items: items.map(mapTicket),
    total: Number(countRows[0]?.count ?? 0),
    page,
    pageSize,
  };
}

export async function getTicketDetail(id: string): Promise<TicketDetailPayload | null> {
  await ensureV3Tables();
  const sql = getRequiredDb();
  const tickets = await sql<Record<string, unknown>[]>`
    select *
    from v3_exception_tickets
    where id = ${id}
  `;
  const ticketRow = tickets[0];
  if (!ticketRow) {
    return null;
  }

  const ticket = mapTicket(ticketRow);
  const [snapshotRows, approvalRows, compensationRows, inventoryRows, scanRows] = await Promise.all([
    sql<Record<string, unknown>[]>`
      select *
      from v3_waybill_snapshots
      where external_code = ${ticket.externalCode}
    `,
    sql<Record<string, unknown>[]>`
      select *
      from v3_approval_records
      where ticket_id = ${id}
      order by created_at asc
    `,
    sql<Record<string, unknown>[]>`
      select *
      from v3_compensation_records
      where ticket_id = ${id}
      order by created_at asc
    `,
    sql<Record<string, unknown>[]>`
      select *
      from v3_inventory_events
      where ticket_id = ${id}
      order by created_at asc
    `,
    sql<Record<string, unknown>[]>`
      select *
      from v3_scan_records
      where ticket_id = ${id}
      order by created_at asc
    `,
  ]);
  const snapshot = mapSnapshot(snapshotRows[0]);

  const approvals = approvalRows.map(
    (row): ApprovalRecord => ({
      id: String(row.id),
      ticketId: String(row.ticket_id),
      actionKey: String(row.action_key),
      actorName: String(row.actor_name),
      actorRole: row.actor_role as UserRole,
      action: String(row.action),
      stage: String(row.stage),
      comment: String(row.comment ?? ""),
      expectedVersion: Number(row.expected_version ?? 0),
      nextVersion: Number(row.next_version ?? 0),
      resolutionType: (row.resolution_type as ApprovalRecord["resolutionType"]) ?? null,
      createdAt: String(row.created_at),
    }),
  );
  const compensations = compensationRows.map(
    (row): CompensationRecord => ({
      id: String(row.id),
      ticketId: String(row.ticket_id),
      approvalRecordId: String(row.approval_record_id),
      direction: row.direction as CompensationRecord["direction"],
      amount: Number(row.amount ?? 0),
      status: row.status as CompensationRecord["status"],
      note: String(row.note ?? ""),
      createdAt: String(row.created_at),
    }),
  );
  const inventoryEvents = inventoryRows.map(
    (row): InventoryEvent => ({
      id: String(row.id),
      ticketId: String(row.ticket_id),
      approvalRecordId: String(row.approval_record_id),
      eventType: row.event_type as InventoryEvent["eventType"],
      quantity: Number(row.quantity ?? 0),
      skuCode: String(row.sku_code ?? ""),
      batchCode: String(row.batch_code ?? ""),
      note: String(row.note ?? ""),
      createdAt: String(row.created_at),
    }),
  );
  const scanRecords = scanRows.map(
    (row): ScanRecord => ({
      id: String(row.id),
      batchCode: String(row.batch_code),
      externalCode: String(row.external_code),
      skuCode: String(row.sku_code),
      expectedQuantity: Number(row.expected_quantity ?? 0),
      scannedQuantity: Number(row.scanned_quantity ?? 0),
      damageLevel: Number(row.damage_level ?? 0),
      specMatch: Boolean(row.spec_match),
      labelMatch: Boolean(row.label_match),
      operatorName: String(row.operator_name ?? ""),
      deviceCode: String(row.device_code ?? ""),
      result: row.result as ScanRecord["result"],
      exceptionSubtype: String(row.exception_subtype ?? ""),
      holdStatus: row.hold_status as ScanRecord["holdStatus"],
      ticketId: row.ticket_id ? String(row.ticket_id) : null,
      ruleHits: parseJson<Array<{ ruleId: string; reason: string }>>(row.rule_hits, []),
      createdAt: String(row.created_at),
    }),
  );

  return {
    ticket,
    snapshot,
    snapshotSource: ticket.snapshotSyncMode,
    approvals,
    compensations,
    inventoryEvents,
    scanRecords,
  };
}

export async function getDashboard(): Promise<DashboardPayload> {
  await ensureV3Tables();
  const sql = getRequiredDb();

  const [statRows, syncRows, recentTicketsRows, recentLogs] = await Promise.all([
    sql<Array<{ metric: string; value: string }>>`
      select 'total' as metric, count(*)::text as value from v3_exception_tickets
      union all
      select 'pending_level1' as metric, count(*)::text as value from v3_exception_tickets where status = 'pending_level1'
      union all
      select 'pending_level2' as metric, count(*)::text as value from v3_exception_tickets where status = 'pending_level2'
      union all
      select 'completed' as metric, count(*)::text as value from v3_exception_tickets where status in ('completed', 'fast_released')
      union all
      select 'locked' as metric, count(*)::text as value from v3_scan_records where hold_status in ('locked', 'escalated')
    `,
    sql<Array<{ success_count: string; total_count: string }>>`
      select
        count(*) filter (where success = true)::text as success_count,
        count(*)::text as total_count
      from v3_sync_logs
      where created_at >= now() - interval '7 days'
    `,
    sql<Record<string, unknown>[]>`
      select *
      from v3_exception_tickets
      order by created_at desc
      limit 8
    `,
    listSyncLogs(8),
  ]);
  const syncSuccessRate =
    Number(syncRows[0]?.total_count ?? 0) > 0
      ? Math.round(
          (Number(syncRows[0]?.success_count ?? 0) / Number(syncRows[0]?.total_count ?? 1)) * 100,
        )
      : 100;

  const statMap = new Map(statRows.map((item) => [item.metric, Number(item.value)]));

  return {
    stats: {
      totalTickets: statMap.get("total") ?? 0,
      pendingLevel1: statMap.get("pending_level1") ?? 0,
      pendingLevel2: statMap.get("pending_level2") ?? 0,
      completedTickets: statMap.get("completed") ?? 0,
      lockedBatches: statMap.get("locked") ?? 0,
      syncSuccessRate,
    },
    recentTickets: recentTicketsRows.map(mapTicket),
    recentSyncLogs: recentLogs,
  };
}
