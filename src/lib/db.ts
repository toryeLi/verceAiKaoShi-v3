import postgres from "postgres";

import { DEFAULT_QC_RULES, DEFAULT_WORKFLOW_CONFIG } from "@/lib/defaults";

declare global {
  var __v3_sql__: ReturnType<typeof postgres> | undefined;
  var __v3_schema_ready__: Promise<boolean> | undefined;
}

const DB_POOL_MAX = Number(process.env.V3_DB_POOL_MAX ?? 6);
const DB_IDLE_TIMEOUT_SECONDS = Number(process.env.V3_DB_IDLE_TIMEOUT_SECONDS ?? 60);
const DB_CONNECT_TIMEOUT_SECONDS = Number(process.env.V3_DB_CONNECT_TIMEOUT_SECONDS ?? 10);

export function getDb() {
  const databaseUrl =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.PRISMA_DATABASE_URL;

  if (!databaseUrl) {
    return null;
  }

  if (!global.__v3_sql__) {
    global.__v3_sql__ = postgres(databaseUrl, {
      max: Math.max(2, DB_POOL_MAX),
      idle_timeout: Math.max(10, DB_IDLE_TIMEOUT_SECONDS),
      connect_timeout: Math.max(3, DB_CONNECT_TIMEOUT_SECONDS),
      prepare: false,
    });
  }

  return global.__v3_sql__;
}

export function getRequiredDb() {
  const sql = getDb();
  if (!sql) {
    throw new Error("未配置 DATABASE_URL，V3 无法连接独立数据库。");
  }
  return sql;
}

async function runV3Migrations() {
  const sql = getRequiredDb();

  await sql`
    create table if not exists v3_waybill_snapshots (
      external_code text primary key,
      sender_store text not null default '',
      sender_name text not null default '',
      sender_phone text not null default '',
      sender_address text not null default '',
      receiver_store text not null default '',
      receiver_name text not null default '',
      receiver_phone text not null default '',
      receiver_address text not null default '',
      amount numeric(12, 2) not null default 0,
      waybill_status text not null default 'imported',
      sku_code text not null default '',
      sku_name text not null default '',
      sku_quantity numeric(12, 2) not null default 0,
      sku_spec text not null default '',
      note text not null default '',
      source_updated_at timestamptz null,
      synced_at timestamptz not null default now(),
      payload jsonb not null default '{}'::jsonb
    );
  `;

  await sql`
    alter table v3_waybill_snapshots
    add column if not exists sender_store text not null default '',
    add column if not exists sender_name text not null default '',
    add column if not exists sender_phone text not null default '',
    add column if not exists sender_address text not null default '',
    add column if not exists amount numeric(12, 2) not null default 0,
    add column if not exists waybill_status text not null default 'imported',
    add column if not exists source_updated_at timestamptz null,
    add column if not exists synced_at timestamptz not null default now(),
    add column if not exists payload jsonb not null default '{}'::jsonb
  `;

  await sql`
    create table if not exists v3_sync_logs (
      id text primary key,
      request_id text not null unique,
      endpoint text not null,
      request_summary jsonb not null default '{}'::jsonb,
      response_status integer null,
      duration_ms integer not null default 0,
      success boolean not null default false,
      error_message text not null default '',
      created_at timestamptz not null default now()
    );
  `;

  await sql`
    create table if not exists v3_system_config (
      id text primary key,
      config jsonb not null,
      updated_at timestamptz not null default now()
    );
  `;

  await sql`create table if not exists import_tasks (
    id text primary key, file_name text not null, status text not null default 'PENDING',
    total_rows integer not null default 0, processed_rows integer not null default 0,
    success_rows integer not null default 0, failed_rows integer not null default 0,
    total_batches integer not null default 0, completed_batches integer not null default 0,
    trace_id text not null, degraded boolean not null default false,
    created_at timestamptz not null default now(), completed_at timestamptz null
  );
  create index if not exists import_tasks_status_created_idx on import_tasks(status, created_at desc);
  create table if not exists import_task_batches (
    id text primary key, task_id text not null references import_tasks(id) on delete cascade,
    unit_id text not null, batch_index integer not null, start_row integer not null, end_row integer not null,
    status text not null default 'PENDING', retry_count integer not null default 0,
    locked_at timestamptz null, completed_at timestamptz null, unique(task_id, unit_id)
  );
  create table if not exists import_task_errors (
    id text primary key, task_id text not null references import_tasks(id) on delete cascade,
    unit_id text not null, batch_index integer not null, row_number integer not null,
    field_name text not null, raw_value text not null default '', error_code text not null,
    error_reason text not null, trace_id text not null, created_at timestamptz not null default now()
  );
  create index if not exists import_task_errors_task_idx on import_task_errors(task_id, unit_id, error_code);
  create table if not exists event_outbox (
    id text primary key, aggregate_id text not null, event_type text not null,
    payload jsonb not null, status text not null default 'PENDING', retry_count integer not null default 0,
    next_retry_at timestamptz not null default now(), created_at timestamptz not null default now(), sent_at timestamptz null
  );
  create index if not exists event_outbox_dispatch_idx on event_outbox(status, next_retry_at);
  create table if not exists batch_performance_log (
    id text primary key, task_id text not null, unit_id text not null, batch_index integer not null,
    parse_duration_ms integer not null default 0, rule_duration_ms integer not null default 0,
    validate_duration_ms integer not null default 0, insert_duration_ms integer not null default 0,
    total_duration_ms integer not null default 0, status text not null, trace_id text not null, created_at timestamptz not null default now(), unique(task_id, unit_id)
  );
  create table if not exists trace_events (
    id text primary key, trace_id text not null, task_id text not null, unit_id text null,
    event_name text not null, event_status text not null, message text not null default '', occurred_at timestamptz not null default now()
  );
  create index if not exists trace_events_trace_idx on trace_events(trace_id, occurred_at);
  `;
  await sql`create table if not exists sku_master (
    id text primary key, sku_code text not null unique, name text not null default '',
    spec text not null default '', unit text not null default '', created_at timestamptz not null default now()
  );
  create table if not exists import_waybills (
    id text primary key, task_id text not null references import_tasks(id) on delete cascade,
    external_order_no text not null, sku_code text not null, quantity numeric(12,2) not null default 0,
    payload jsonb not null default '{}'::jsonb, created_at timestamptz not null default now(),
    unique(task_id, external_order_no)
  );`;

  await sql`
    create table if not exists v3_qc_rules (
      id text primary key,
      name text not null,
      subtype text not null,
      severity text not null,
      auto_create_ticket boolean not null default true,
      direct_to_level2 boolean not null default false,
      quantity_diff_threshold numeric(12, 2) not null default 0,
      damage_level_threshold integer not null default 0,
      require_spec_match boolean not null default false,
      require_label_match boolean not null default false,
      hold_timeout_minutes integer not null default 30,
      enabled boolean not null default true,
      updated_at timestamptz not null default now()
    );
  `;

  await sql`
    create table if not exists v3_exception_tickets (
      id text primary key,
      external_code text not null,
      source_kind text not null,
      exception_type text not null,
      exception_subtype text not null default '',
      severity text not null,
      status text not null,
      hold_status text not null default 'none',
      reporter_name text not null,
      reporter_role text not null,
      current_approver_role text null,
      amount numeric(12, 2) not null default 0,
      description text not null default '',
      decision text not null default '',
      resolution_type text null,
      resubmit_count integer not null default 0,
      max_resubmit_count integer not null default 2,
      version integer not null default 1,
      source_request_id text not null default '',
      related_scan_key text null,
      snapshot_sync_mode text not null default 'local_snapshot',
      snapshot_synced_at timestamptz null,
      sla_due_at timestamptz null,
      hold_due_at timestamptz null,
      executed_at timestamptz null,
      completed_at timestamptz null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
  `;

  await sql`
    create index if not exists v3_exception_tickets_status_idx
    on v3_exception_tickets (status, created_at desc);
  `;

  await sql`
    create index if not exists v3_exception_tickets_external_code_idx
    on v3_exception_tickets (external_code, created_at desc);
  `;

  await sql`
    create unique index if not exists v3_exception_tickets_related_scan_key_open_unique
    on v3_exception_tickets (related_scan_key)
    where related_scan_key is not null
      and status in ('pending_level1', 'pending_level2', 'rejected', 'executing');
  `;

  await sql`
    create table if not exists v3_scan_records (
      id text primary key,
      batch_code text not null,
      external_code text not null,
      sku_code text not null,
      expected_quantity numeric(12, 2) not null default 0,
      scanned_quantity numeric(12, 2) not null default 0,
      damage_level integer not null default 0,
      spec_match boolean not null default true,
      label_match boolean not null default true,
      operator_name text not null default '',
      device_code text not null default '',
      result text not null,
      exception_subtype text not null default '',
      hold_status text not null default 'none',
      ticket_id text null,
      rule_hits jsonb not null default '[]'::jsonb,
      created_at timestamptz not null default now()
    );
  `;

  await sql`
    create index if not exists v3_scan_records_ticket_idx
    on v3_scan_records (ticket_id, created_at desc);
  `;

  await sql`
    create table if not exists v3_approval_records (
      id text primary key,
      ticket_id text not null references v3_exception_tickets(id) on delete cascade,
      action_key text not null unique,
      actor_name text not null,
      actor_role text not null,
      action text not null,
      stage text not null,
      comment text not null default '',
      expected_version integer not null,
      next_version integer not null,
      resolution_type text null,
      created_at timestamptz not null default now()
    );
  `;

  await sql`
    create index if not exists v3_approval_records_ticket_idx
    on v3_approval_records (ticket_id, created_at asc);
  `;

  await sql`
    create table if not exists v3_compensation_records (
      id text primary key,
      ticket_id text not null references v3_exception_tickets(id) on delete cascade,
      approval_record_id text not null references v3_approval_records(id) on delete cascade,
      direction text not null,
      amount numeric(12, 2) not null default 0,
      status text not null default 'recorded',
      note text not null default '',
      created_at timestamptz not null default now()
    );
  `;

  await sql`
    create table if not exists v3_inventory_events (
      id text primary key,
      ticket_id text not null references v3_exception_tickets(id) on delete cascade,
      approval_record_id text not null references v3_approval_records(id) on delete cascade,
      event_type text not null,
      quantity numeric(12, 2) not null default 0,
      sku_code text not null default '',
      batch_code text not null default '',
      note text not null default '',
      created_at timestamptz not null default now()
    );
  `;

  await sql`
    insert into v3_system_config (id, config)
    values ('default', ${JSON.stringify(DEFAULT_WORKFLOW_CONFIG)}::jsonb)
    on conflict (id) do nothing;
  `;

  for (const rule of DEFAULT_QC_RULES) {
    await sql`
      insert into v3_qc_rules (
        id,
        name,
        subtype,
        severity,
        auto_create_ticket,
        direct_to_level2,
        quantity_diff_threshold,
        damage_level_threshold,
        require_spec_match,
        require_label_match,
        hold_timeout_minutes,
        enabled
      )
      values (
        ${rule.id},
        ${rule.name},
        ${rule.subtype},
        ${rule.severity},
        ${rule.autoCreateTicket},
        ${rule.directToLevel2},
        ${rule.quantityDiffThreshold},
        ${rule.damageLevelThreshold},
        ${rule.requireSpecMatch},
        ${rule.requireLabelMatch},
        ${rule.holdTimeoutMinutes},
        ${rule.enabled}
      )
      on conflict (id) do nothing;
    `;
  }

  return true;
}

function isMissingSchemaError(error: unknown) {
  if (!error || typeof error !== "object") {
    return false;
  }

  const code = "code" in error ? String(error.code ?? "") : "";
  return code === "42P01" || code === "42703" || code === "42704";
}

async function canReuseExistingSchema() {
  const sql = getRequiredDb();

  try {
    await sql`select external_code, payload, synced_at from v3_waybill_snapshots limit 1`;
    await sql`
      select id, config, updated_at
      from v3_system_config
      where id = 'default'
      limit 1
    `;
    await sql`select id, subtype, enabled from v3_qc_rules limit 1`;
    await sql`
      select id, external_code, snapshot_sync_mode, snapshot_synced_at
      from v3_exception_tickets
      limit 1
    `;
    return true;
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return false;
    }
    throw error;
  }
}

export async function ensureV3Tables() {
  if (!global.__v3_schema_ready__) {
    global.__v3_schema_ready__ = (async () => {
      const schemaReady = await canReuseExistingSchema();
      if (schemaReady) {
        return true;
      }
      return runV3Migrations();
    })().catch((error) => {
      global.__v3_schema_ready__ = undefined;
      throw error;
    });
  }

  return global.__v3_schema_ready__;
}
