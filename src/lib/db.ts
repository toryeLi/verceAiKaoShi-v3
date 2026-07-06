import postgres from "postgres";

import { DEFAULT_QC_RULES, DEFAULT_WORKFLOW_CONFIG } from "@/lib/defaults";

declare global {
  var __v3_sql__: ReturnType<typeof postgres> | undefined;
  var __v3_schema_ready__: Promise<boolean> | undefined;
}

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
      max: 1,
      idle_timeout: 5,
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

export async function ensureV3Tables() {
  if (!global.__v3_schema_ready__) {
    global.__v3_schema_ready__ = runV3Migrations().catch((error) => {
      global.__v3_schema_ready__ = undefined;
      throw error;
    });
  }

  return global.__v3_schema_ready__;
}
