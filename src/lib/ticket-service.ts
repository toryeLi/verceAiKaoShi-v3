import type postgres from "postgres";

import { ensureV3Tables, getRequiredDb } from "@/lib/db";
import { getSnapshot, getTicketDetail, getWorkflowConfig, listQcRules, mapTicket } from "@/lib/repository";
import { getWaybillSnapshotFromV2, listWaybillsFromV2 } from "@/lib/v2-client";
import type {
  ExceptionType,
  InventoryEvent,
  QualityExceptionSubtype,
  ResolutionType,
  SeverityLevel,
  TicketStatus,
  UserRole,
  V2WaybillSnapshot,
  V3Ticket,
} from "@/types/v3";

export type Actor = {
  name: string;
  role: UserRole;
};

type DbTransaction = postgres.TransactionSql;

const WORKFLOW_AUTOMATION_INTERVAL_MS = 30_000;

declare global {
  var __v3_workflow_automation_last_run_at__: number | undefined;
  var __v3_workflow_automation_pending__: Promise<void> | undefined;
}

function addMinutes(date: Date, minutes: number) {
  return new Date(date.getTime() + minutes * 60_000).toISOString();
}

function getSeverityForLogistics(type: string, amount: number): SeverityLevel {
  if (type === "lost" || amount >= 3000) {
    return "critical";
  }
  if (type === "damaged" || amount >= 1200) {
    return "high";
  }
  if (type === "delivery_timeout" || amount >= 500) {
    return "medium";
  }
  return "low";
}

function determineInitialStatus(amount: number, severity: SeverityLevel, threshold: number): TicketStatus {
  if (severity === "critical" || amount >= threshold) {
    return "pending_level2";
  }
  return "pending_level1";
}

function determineApproverRole(status: TicketStatus): UserRole | null {
  if (status === "pending_level1") {
    return "level1_approver";
  }
  if (status === "pending_level2") {
    return "level2_approver";
  }
  return null;
}

function mapDefaultResolution(
  sourceKind: "logistics" | "quality_control",
  exceptionType: ExceptionType,
): ResolutionType {
  if (sourceKind === "quality_control") {
    if (exceptionType === "quantity_mismatch") {
      return "repurchase";
    }
    if (exceptionType === "appearance_damage") {
      return "return_supplier";
    }
    if (exceptionType === "spec_mismatch") {
      return "return_supplier";
    }
    if (exceptionType === "label_error") {
      return "downgrade_sale";
    }
    return "release_goods";
  }

  if (exceptionType === "lost") {
    return "compensate_customer";
  }
  if (exceptionType === "damaged") {
    return "return_to_inventory";
  }
  if (exceptionType === "rejected_by_customer") {
    return "return_to_inventory";
  }
  if (exceptionType === "address_error") {
    return "reship";
  }
  return "compensate_customer";
}

async function getSnapshotOrThrow(externalCode: string, options?: { persist?: boolean }) {
  const normalizedExternalCode = externalCode.trim();
  const localSnapshot = await getSnapshot(normalizedExternalCode);
  if (localSnapshot) {
    void getWaybillSnapshotFromV2(normalizedExternalCode, { persist: true }).catch((error) => {
      console.error("refresh waybill snapshot from V2 failed", error);
    });

    return {
      snapshot: localSnapshot,
      requestId: `local-snapshot-${crypto.randomUUID()}`,
      snapshotSyncMode: "local_snapshot" as const,
      snapshotSyncedAt: localSnapshot.syncedAt ?? new Date().toISOString(),
    };
  }

  const { snapshot, requestId } = await getWaybillSnapshotFromV2(normalizedExternalCode, options);
  if (!snapshot) {
    throw new Error("运单不存在，或 V2 历史列表中无法匹配到该运单。");
  }
  return {
    snapshot,
    requestId,
    snapshotSyncMode: "realtime_v2" as const,
    snapshotSyncedAt: new Date().toISOString(),
  };
}

async function runWorkflowAutomationNow() {
  await ensureV3Tables();
  const sql = getRequiredDb();
  const config = await getWorkflowConfig();

  await sql.begin(async (tx) => {
    const level1Expired = await tx<Record<string, unknown>[]>`
      select *
      from v3_exception_tickets
      where status = 'pending_level1'
        and sla_due_at is not null
        and sla_due_at < now()
      for update
    `;

    for (const row of level1Expired) {
      const nextVersion = Number(row.version ?? 1) + 1;
      await tx`
        update v3_exception_tickets
        set status = 'pending_level2',
            current_approver_role = 'level2_approver',
            sla_due_at = ${addMinutes(new Date(), config.level2TimeoutMinutes)},
            updated_at = now(),
            version = ${nextVersion}
        where id = ${String(row.id)}
      `;
      await tx`
        insert into v3_approval_records (
          id,
          ticket_id,
          action_key,
          actor_name,
          actor_role,
          action,
          stage,
          comment,
          expected_version,
          next_version,
          resolution_type
        )
        values (
          ${crypto.randomUUID()},
          ${String(row.id)},
          ${`auto-escalate-l1-${String(row.id)}-${nextVersion}`},
          'system',
          'level2_approver',
          'auto_escalate',
          'level1_timeout',
          '一审超时，系统自动升级到二审。',
          ${Number(row.version ?? 1)},
          ${nextVersion},
          null
        )
        on conflict (action_key) do nothing
      `;
    }

    const holdExpired = await tx<Record<string, unknown>[]>`
      select *
      from v3_exception_tickets
      where source_kind = 'quality_control'
        and hold_status = 'locked'
        and hold_due_at is not null
        and hold_due_at < now()
        and status in ('pending_level1', 'rejected')
      for update
    `;

    for (const row of holdExpired) {
      const nextVersion = Number(row.version ?? 1) + 1;
      await tx`
        update v3_exception_tickets
        set status = 'pending_level2',
            hold_status = 'escalated',
            current_approver_role = 'level2_approver',
            sla_due_at = ${addMinutes(new Date(), config.level2TimeoutMinutes)},
            updated_at = now(),
            version = ${nextVersion}
        where id = ${String(row.id)}
      `;
      await tx`
        update v3_scan_records
        set hold_status = 'escalated'
        where ticket_id = ${String(row.id)}
      `;
      await tx`
        insert into v3_approval_records (
          id,
          ticket_id,
          action_key,
          actor_name,
          actor_role,
          action,
          stage,
          comment,
          expected_version,
          next_version,
          resolution_type
        )
        values (
          ${crypto.randomUUID()},
          ${String(row.id)},
          ${`auto-hold-escalate-${String(row.id)}-${nextVersion}`},
          'system',
          'level2_approver',
          'auto_escalate',
          'qc_hold_timeout',
          '品控暂扣超时，系统强制升级到二审。',
          ${Number(row.version ?? 1)},
          ${nextVersion},
          null
        )
        on conflict (action_key) do nothing
      `;
    }

    const level2Expired = await tx<Record<string, unknown>[]>`
      select *
      from v3_exception_tickets
      where status = 'pending_level2'
        and sla_due_at is not null
        and sla_due_at < now()
      for update
    `;

    for (const row of level2Expired) {
      const nextVersion = Number(row.version ?? 1) + 1;
      await tx`
        update v3_exception_tickets
        set status = 'timed_out_closed',
            current_approver_role = null,
            hold_status = case
              when source_kind = 'quality_control' then 'resolved'
              else hold_status
            end,
            completed_at = now(),
            updated_at = now(),
            version = ${nextVersion}
        where id = ${String(row.id)}
      `;
      await tx`
        update v3_scan_records
        set hold_status = 'resolved'
        where ticket_id = ${String(row.id)}
      `;
      await tx`
        insert into v3_approval_records (
          id,
          ticket_id,
          action_key,
          actor_name,
          actor_role,
          action,
          stage,
          comment,
          expected_version,
          next_version,
          resolution_type
        )
        values (
          ${crypto.randomUUID()},
          ${String(row.id)},
          ${`auto-close-l2-${String(row.id)}-${nextVersion}`},
          'system',
          'level2_approver',
          'auto_close',
          'level2_timeout',
          '二审超时，系统按兜底方案自动关闭并释放锁定。',
          ${Number(row.version ?? 1)},
          ${nextVersion},
          'manual_followup'
        )
        on conflict (action_key) do nothing
      `;
    }
  });
}

export async function runWorkflowAutomation(force = false) {
  const lastRunAt = global.__v3_workflow_automation_last_run_at__ ?? 0;
  if (!force && lastRunAt > 0 && Date.now() - lastRunAt < WORKFLOW_AUTOMATION_INTERVAL_MS) {
    return;
  }

  if (global.__v3_workflow_automation_pending__) {
    return global.__v3_workflow_automation_pending__;
  }

  global.__v3_workflow_automation_pending__ = runWorkflowAutomationNow()
    .then(() => {
      global.__v3_workflow_automation_last_run_at__ = Date.now();
    })
    .finally(() => {
      global.__v3_workflow_automation_pending__ = undefined;
    });

  return global.__v3_workflow_automation_pending__;
}

export async function createLogisticsTicket(input: {
  externalCode: string;
  exceptionType: string;
  amount: number;
  description: string;
  actor: Actor;
}) {
  const config = await getWorkflowConfig();
  const { snapshot, requestId, snapshotSyncMode, snapshotSyncedAt } = await getSnapshotOrThrow(
    input.externalCode.trim(),
    { persist: false },
  );
  const severity = getSeverityForLogistics(input.exceptionType, input.amount);
  const initialStatus = determineInitialStatus(
    input.amount,
    severity,
    config.approvalAmountThresholdLevel2,
  );

  const sql = getRequiredDb();
  const id = crypto.randomUUID();
  const rows = await sql<Record<string, unknown>[]>`
    with snapshot_upsert as (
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
      returning external_code
    )
    insert into v3_exception_tickets (
      id,
      external_code,
      source_kind,
      exception_type,
      exception_subtype,
      severity,
      status,
      hold_status,
      reporter_name,
      reporter_role,
      current_approver_role,
      amount,
      description,
      decision,
      resolution_type,
      resubmit_count,
      max_resubmit_count,
      version,
      source_request_id,
      related_scan_key,
      snapshot_sync_mode,
      snapshot_synced_at,
      sla_due_at,
      hold_due_at
    )
    select
      ${id},
      ${snapshot.externalCode},
      'logistics',
      ${input.exceptionType},
      ${input.exceptionType},
      ${severity},
      ${initialStatus},
      'none',
      ${input.actor.name},
      ${input.actor.role},
      ${determineApproverRole(initialStatus)},
      ${input.amount},
      ${input.description.trim()},
      '',
      null,
      0,
      ${config.maxResubmitCount},
      1,
      ${requestId},
      null,
      ${snapshotSyncMode},
      ${snapshotSyncedAt},
      ${addMinutes(
        new Date(),
        initialStatus === "pending_level2"
          ? config.level2TimeoutMinutes
          : config.level1TimeoutMinutes,
      )},
      null
    from snapshot_upsert
    returning *
  `;

  const ticketRow = rows[0];
  if (!ticketRow) {
    throw new Error("创建物流异常工单后未返回工单记录");
  }

  return {
    ticket: mapTicket(ticketRow),
    requestId,
  } satisfies { ticket: V3Ticket; requestId: string };
}

function pickHigherSeverity(left: SeverityLevel, right: SeverityLevel) {
  const rank: Record<SeverityLevel, number> = { low: 1, medium: 2, high: 3, critical: 4 };
  return rank[left] >= rank[right] ? left : right;
}

function getSeverityRank(value: SeverityLevel) {
  return { low: 1, medium: 2, high: 3, critical: 4 }[value];
}

function evaluateQcReason(
  subtype: QualityExceptionSubtype,
  scan: {
    batchCode: string;
    expectedQuantity: number;
    scannedQuantity: number;
    damageLevel: number;
    specMatch: boolean;
    labelMatch: boolean;
  },
  rule: {
    quantityDiffThreshold: number;
    damageLevelThreshold: number;
    requireSpecMatch: boolean;
    requireLabelMatch: boolean;
  },
) {
  if (subtype === "quantity_mismatch") {
    const diff = Math.abs(scan.expectedQuantity - scan.scannedQuantity);
    return diff >= rule.quantityDiffThreshold && diff > 0
      ? `数量差异 ${diff}，达到阈值 ${rule.quantityDiffThreshold}`
      : "";
  }
  if (subtype === "appearance_damage") {
    return scan.damageLevel >= rule.damageLevelThreshold && scan.damageLevel > 0
      ? `破损等级 ${scan.damageLevel}，达到阈值 ${rule.damageLevelThreshold}`
      : "";
  }
  if (subtype === "spec_mismatch") {
    return rule.requireSpecMatch && !scan.specMatch ? "规格校验失败" : "";
  }
  if (subtype === "label_error") {
    return rule.requireLabelMatch && !scan.labelMatch ? "标签校验失败" : "";
  }
  if (subtype === "batch_abnormal") {
    return scan.batchCode.toUpperCase().includes("ABN") ? "批次号包含异常标记 ABN" : "";
  }
  return "";
}

export async function submitQcScan(input: {
  externalCode: string;
  batchCode: string;
  skuCode: string;
  expectedQuantity: number;
  scannedQuantity: number;
  damageLevel: number;
  specMatch: boolean;
  labelMatch: boolean;
  operatorName: string;
  deviceCode: string;
}) {
  const config = await getWorkflowConfig();
  const rules = (await listQcRules()).filter((rule) => rule.enabled);
  const { snapshot, requestId, snapshotSyncMode, snapshotSyncedAt } = await getSnapshotOrThrow(
    input.externalCode.trim(),
  );

  const hits = rules
    .map((rule) => ({
      rule,
      reason: evaluateQcReason(
        rule.subtype,
        {
          batchCode: input.batchCode,
          expectedQuantity: input.expectedQuantity,
          scannedQuantity: input.scannedQuantity,
          damageLevel: input.damageLevel,
          specMatch: input.specMatch,
          labelMatch: input.labelMatch,
        },
        rule,
      ),
    }))
    .filter((item) => item.reason);

  const sql = getRequiredDb();

  if (hits.length === 0) {
    const scanId = crypto.randomUUID();
    await sql`
      insert into v3_scan_records (
        id,
        batch_code,
        external_code,
        sku_code,
        expected_quantity,
        scanned_quantity,
        damage_level,
        spec_match,
        label_match,
        operator_name,
        device_code,
        result,
        exception_subtype,
        hold_status,
        ticket_id,
        rule_hits
      )
      values (
        ${scanId},
        ${input.batchCode},
        ${snapshot.externalCode},
        ${input.skuCode},
        ${input.expectedQuantity},
        ${input.scannedQuantity},
        ${input.damageLevel},
        ${input.specMatch},
        ${input.labelMatch},
        ${input.operatorName},
        ${input.deviceCode},
        'passed',
        '',
        'none',
        null,
        '[]'::jsonb
      )
    `;

    return { ticket: null, scanId, requestId };
  }

  let severity: SeverityLevel = "low";
  let directToLevel2 = false;
  let holdTimeoutMinutes = config.qcDefaultHoldTimeoutMinutes;
  for (const item of hits) {
    severity = pickHigherSeverity(severity, item.rule.severity);
    directToLevel2 = directToLevel2 || item.rule.directToLevel2;
    holdTimeoutMinutes = Math.min(holdTimeoutMinutes, item.rule.holdTimeoutMinutes);
  }

  const primaryHit = [...hits].sort(
    (left, right) => getSeverityRank(right.rule.severity) - getSeverityRank(left.rule.severity),
  )[0];

  const relatedScanKey = `${input.batchCode}::${input.skuCode}`;

  const ticket = await sql.begin(async (tx) => {
    const openTickets = await tx<Record<string, unknown>[]>`
      select *
      from v3_exception_tickets
      where related_scan_key = ${relatedScanKey}
        and status in ('pending_level1', 'pending_level2', 'rejected', 'executing')
      for update
    `;

    let ticketId = openTickets[0]?.id ? String(openTickets[0].id) : "";

    if (!ticketId) {
      const initialStatus: TicketStatus = directToLevel2 ? "pending_level2" : "pending_level1";
      ticketId = crypto.randomUUID();
      await tx`
        insert into v3_exception_tickets (
          id,
          external_code,
          source_kind,
          exception_type,
          exception_subtype,
          severity,
          status,
          hold_status,
          reporter_name,
          reporter_role,
          current_approver_role,
          amount,
          description,
          decision,
          resolution_type,
          resubmit_count,
          max_resubmit_count,
          version,
          source_request_id,
          related_scan_key,
          snapshot_sync_mode,
          snapshot_synced_at,
          sla_due_at,
          hold_due_at
        )
        values (
          ${ticketId},
          ${snapshot.externalCode},
          'quality_control',
          ${primaryHit.rule.subtype},
          ${primaryHit.rule.subtype},
          ${severity},
          ${initialStatus},
          'locked',
          ${input.operatorName},
          'reporter',
          ${determineApproverRole(initialStatus)},
          0,
          ${hits.map((item) => `${item.rule.name}: ${item.reason}`).join("；")},
          '',
          null,
          0,
          ${config.maxResubmitCount},
          1,
          ${requestId},
          ${relatedScanKey},
          ${snapshotSyncMode},
          ${snapshotSyncedAt},
          ${addMinutes(
            new Date(),
            initialStatus === "pending_level2"
              ? config.level2TimeoutMinutes
              : config.level1TimeoutMinutes,
          )},
          ${addMinutes(new Date(), holdTimeoutMinutes)}
        )
      `;
    }

    await tx`
      insert into v3_scan_records (
        id,
        batch_code,
        external_code,
        sku_code,
        expected_quantity,
        scanned_quantity,
        damage_level,
        spec_match,
        label_match,
        operator_name,
        device_code,
        result,
        exception_subtype,
        hold_status,
        ticket_id,
        rule_hits
      )
      values (
        ${crypto.randomUUID()},
        ${input.batchCode},
        ${snapshot.externalCode},
        ${input.skuCode},
        ${input.expectedQuantity},
        ${input.scannedQuantity},
        ${input.damageLevel},
        ${input.specMatch},
        ${input.labelMatch},
        ${input.operatorName},
        ${input.deviceCode},
        'exception',
        ${primaryHit.rule.subtype},
        'locked',
        ${ticketId},
        ${JSON.stringify(
          hits.map((item) => ({
            ruleId: item.rule.id,
            reason: item.reason,
          })),
        )}::jsonb
      )
    `;

    return ticketId;
  });

  return { ticket: await getTicketDetail(ticket), scanId: null, requestId };
}

function assertCanReview(ticket: Record<string, unknown>, actor: Actor) {
  if (String(ticket.reporter_name) === actor.name) {
    throw new Error("上报人不能审批自己提交的工单。");
  }

  if (ticket.status === "pending_level1" && actor.role !== "level1_approver") {
    throw new Error("当前工单处于一审阶段，仅一审审批人可处理。");
  }

  if (ticket.status === "pending_level2" && actor.role !== "level2_approver") {
    throw new Error("当前工单处于二审阶段，仅二审审批人可处理。");
  }
}

async function createSideEffects(tx: DbTransaction, input: {
  ticket: Record<string, unknown>;
  approvalRecordId: string;
  resolutionType: ResolutionType;
  snapshot: V2WaybillSnapshot | null;
}) {
  const quantity = input.snapshot?.skuQuantity ?? 0;
  const batchCode = String(input.ticket.related_scan_key ?? "").split("::")[0] ?? "";
  const skuCode = input.snapshot?.skuCode ?? "";
  const amount = Number(input.ticket.amount ?? 0);
  const ticketId = String(input.ticket.id);

  const insertInventory = async (eventType: InventoryEvent["eventType"], note: string) => {
    await tx`
      insert into v3_inventory_events (
        id,
        ticket_id,
        approval_record_id,
        event_type,
        quantity,
        sku_code,
        batch_code,
        note
      )
      values (
        ${crypto.randomUUID()},
        ${ticketId},
        ${input.approvalRecordId},
        ${eventType},
        ${quantity},
        ${skuCode},
        ${batchCode},
        ${note}
      )
    `;
  };

  const insertCompensation = async (
    direction: "customer_compensation" | "supplier_recovery",
    note: string,
  ) => {
    await tx`
      insert into v3_compensation_records (
        id,
        ticket_id,
        approval_record_id,
        direction,
        amount,
        status,
        note
      )
      values (
        ${crypto.randomUUID()},
        ${ticketId},
        ${input.approvalRecordId},
        ${direction},
        ${amount},
        'recorded',
        ${note}
      )
    `;
  };

  switch (input.resolutionType) {
    case "compensate_customer":
      await insertCompensation("customer_compensation", "客户理赔记录");
      break;
    case "reship":
      await insertInventory("reship", "重新发货");
      break;
    case "return_to_inventory":
      await insertInventory("restock", "客户拒收或破损回库");
      break;
    case "return_supplier":
      await insertInventory("supplier_return", "退回供应商");
      await insertCompensation("supplier_recovery", "向供应商追偿");
      break;
    case "repurchase":
      await insertInventory("repurchase", "重新采购替代品");
      await insertCompensation("supplier_recovery", "采购差额追偿");
      break;
    case "downgrade_sale":
      await insertInventory("release", "降级处理后放行");
      await insertCompensation("supplier_recovery", "差价追偿");
      break;
    case "release_goods":
      await insertInventory("release", "放行货物");
      break;
    default:
      break;
  }
}

export async function actOnTicket(input: {
  ticketId: string;
  action: "approve" | "reject" | "resubmit" | "fast_release";
  comment: string;
  expectedVersion: number;
  resolutionType?: ResolutionType | null;
  actor: Actor;
  actionKey: string;
}) {
  await runWorkflowAutomation();
  const sql = getRequiredDb();
  const config = await getWorkflowConfig();

  const existing = await sql<Record<string, unknown>[]>`
    select ticket_id
    from v3_approval_records
    where action_key = ${input.actionKey}
  `;
  if (existing[0]?.ticket_id) {
    return await getTicketDetail(String(existing[0].ticket_id));
  }

  await sql.begin(async (tx) => {
    const rows = await tx<Record<string, unknown>[]>`
      select *
      from v3_exception_tickets
      where id = ${input.ticketId}
      for update
    `;
    const ticket = rows[0];
    if (!ticket) {
      throw new Error("工单不存在。");
    }

    if (Number(ticket.version ?? 0) !== input.expectedVersion) {
      throw new Error("工单已被其他人处理，请刷新后重试。");
    }

    const approvalRecordId = crypto.randomUUID();
    const resolutionType =
      input.resolutionType ??
      mapDefaultResolution(
        ticket.source_kind as "logistics" | "quality_control",
        ticket.exception_type as ExceptionType,
      );
    const snapshot = await getSnapshot(String(ticket.external_code));
    const nextVersion = Number(ticket.version ?? 1) + 1;

    if (input.action === "approve") {
      assertCanReview(ticket, input.actor);

      if (ticket.status === "pending_level1") {
        const shouldEscalate =
          Number(ticket.amount ?? 0) >= config.approvalAmountThresholdLevel2 ||
          String(ticket.severity) === "critical";

        if (shouldEscalate) {
          await tx`
            update v3_exception_tickets
            set status = 'pending_level2',
                current_approver_role = 'level2_approver',
                decision = ${input.comment.trim()},
                sla_due_at = ${addMinutes(new Date(), config.level2TimeoutMinutes)},
                updated_at = now(),
                version = ${nextVersion}
            where id = ${input.ticketId}
          `;
          await tx`
            insert into v3_approval_records (
              id,
              ticket_id,
              action_key,
              actor_name,
              actor_role,
              action,
              stage,
              comment,
              expected_version,
              next_version,
              resolution_type
            )
            values (
              ${approvalRecordId},
              ${input.ticketId},
              ${input.actionKey},
              ${input.actor.name},
              ${input.actor.role},
              'approve',
              'level1',
              ${input.comment.trim()},
              ${input.expectedVersion},
              ${nextVersion},
              null
            )
          `;
          return;
        }
      }

      await tx`
        update v3_exception_tickets
        set status = 'completed',
            current_approver_role = null,
            hold_status = case
              when source_kind = 'quality_control' then 'resolved'
              else hold_status
            end,
            resolution_type = ${resolutionType},
            decision = ${input.comment.trim()},
            executed_at = now(),
            completed_at = now(),
            updated_at = now(),
            version = ${nextVersion}
        where id = ${input.ticketId}
      `;
      await tx`
        update v3_scan_records
        set hold_status = 'resolved'
        where ticket_id = ${input.ticketId}
      `;
      await tx`
        insert into v3_approval_records (
          id,
          ticket_id,
          action_key,
          actor_name,
          actor_role,
          action,
          stage,
          comment,
          expected_version,
          next_version,
          resolution_type
        )
        values (
          ${approvalRecordId},
          ${input.ticketId},
          ${input.actionKey},
          ${input.actor.name},
          ${input.actor.role},
          'approve',
          ${ticket.status === "pending_level1" ? "level1" : "level2"},
          ${input.comment.trim()},
          ${input.expectedVersion},
          ${nextVersion},
          ${resolutionType}
        )
      `;
      await createSideEffects(tx, { ticket, approvalRecordId, resolutionType, snapshot });
      return;
    }

    if (input.action === "reject") {
      assertCanReview(ticket, input.actor);
      await tx`
        update v3_exception_tickets
        set status = 'rejected',
            current_approver_role = null,
            decision = ${input.comment.trim()},
            updated_at = now(),
            version = ${nextVersion}
        where id = ${input.ticketId}
      `;
      await tx`
        insert into v3_approval_records (
          id,
          ticket_id,
          action_key,
          actor_name,
          actor_role,
          action,
          stage,
          comment,
          expected_version,
          next_version,
          resolution_type
        )
        values (
          ${approvalRecordId},
          ${input.ticketId},
          ${input.actionKey},
          ${input.actor.name},
          ${input.actor.role},
          'reject',
          ${ticket.status === "pending_level1" ? "level1" : "level2"},
          ${input.comment.trim()},
          ${input.expectedVersion},
          ${nextVersion},
          null
        )
      `;
      return;
    }

    if (input.action === "resubmit") {
      if (String(ticket.reporter_name) !== input.actor.name) {
        throw new Error("仅上报人本人可以重新提交。");
      }
      if (ticket.status !== "rejected") {
        throw new Error("仅已驳回工单允许重新提交。");
      }
      if (Number(ticket.resubmit_count ?? 0) >= Number(ticket.max_resubmit_count ?? 0)) {
        throw new Error("已达到重新提交次数上限。");
      }

      const nextStatus = determineInitialStatus(
        Number(ticket.amount ?? 0),
        ticket.severity as SeverityLevel,
        config.approvalAmountThresholdLevel2,
      );
      await tx`
        update v3_exception_tickets
        set status = ${nextStatus},
            current_approver_role = ${determineApproverRole(nextStatus)},
            resubmit_count = resubmit_count + 1,
            decision = ${input.comment.trim()},
            sla_due_at = ${addMinutes(
              new Date(),
              nextStatus === "pending_level2"
                ? config.level2TimeoutMinutes
                : config.level1TimeoutMinutes,
            )},
            updated_at = now(),
            version = ${nextVersion}
        where id = ${input.ticketId}
      `;
      await tx`
        insert into v3_approval_records (
          id,
          ticket_id,
          action_key,
          actor_name,
          actor_role,
          action,
          stage,
          comment,
          expected_version,
          next_version,
          resolution_type
        )
        values (
          ${approvalRecordId},
          ${input.ticketId},
          ${input.actionKey},
          ${input.actor.name},
          ${input.actor.role},
          'resubmit',
          'reporter',
          ${input.comment.trim()},
          ${input.expectedVersion},
          ${nextVersion},
          null
        )
      `;
      return;
    }

    if (input.action === "fast_release") {
      if (input.actor.role !== "qc_manager") {
        throw new Error("仅品控主管可执行误判快速放行。");
      }
      if (ticket.source_kind !== "quality_control") {
        throw new Error("快速放行仅适用于品控异常工单。");
      }

      await tx`
        update v3_exception_tickets
        set status = 'fast_released',
            current_approver_role = null,
            hold_status = 'fast_released',
            resolution_type = 'release_goods',
            decision = ${input.comment.trim()},
            executed_at = now(),
            completed_at = now(),
            updated_at = now(),
            version = ${nextVersion}
        where id = ${input.ticketId}
      `;
      await tx`
        update v3_scan_records
        set hold_status = 'fast_released'
        where ticket_id = ${input.ticketId}
      `;
      await tx`
        insert into v3_approval_records (
          id,
          ticket_id,
          action_key,
          actor_name,
          actor_role,
          action,
          stage,
          comment,
          expected_version,
          next_version,
          resolution_type
        )
        values (
          ${approvalRecordId},
          ${input.ticketId},
          ${input.actionKey},
          ${input.actor.name},
          ${input.actor.role},
          'fast_release',
          'qc_manager',
          ${input.comment.trim()},
          ${input.expectedVersion},
          ${nextVersion},
          'release_goods'
        )
      `;
      await createSideEffects(tx, {
        ticket,
        approvalRecordId,
        resolutionType: "release_goods",
        snapshot,
      });
      return;
    }
  });

  return await getTicketDetail(input.ticketId);
}

export async function seedDemoData() {
  await ensureV3Tables();
  const sql = getRequiredDb();

  const existing = await sql<Array<{ count: string }>>`
    select count(*)::text as count
    from v3_exception_tickets
  `;
  if (Number(existing[0]?.count ?? 0) >= 200) {
    return { created: 0, message: "当前工单已达到 200 条以上，跳过种子生成。" };
  }

  const { items } = await listWaybillsFromV2(1, 50);
  if (items.length === 0) {
    throw new Error("V2 历史数据为空，无法生成示例工单。");
  }

  const sqlConfig = await getWorkflowConfig();
  const exceptionTypes = [
    "lost",
    "damaged",
    "rejected_by_customer",
    "delivery_timeout",
    "address_error",
  ] as const;
  const qcTypes = [
    "quantity_mismatch",
    "appearance_damage",
    "spec_mismatch",
    "label_error",
    "batch_abnormal",
  ] as const;
  const statuses: TicketStatus[] = [
    "pending_level1",
    "pending_level2",
    "rejected",
    "completed",
    "fast_released",
  ];

  let created = 0;
  await sql.begin(async (tx) => {
    for (let index = 0; index < 220; index += 1) {
      const snapshot = items[index % items.length];
      const sourceKind = index % 3 === 0 ? "quality_control" : "logistics";
      const status = statuses[index % statuses.length];
      const exceptionType =
        sourceKind === "quality_control"
          ? qcTypes[index % qcTypes.length]
          : exceptionTypes[index % exceptionTypes.length];
      const severity =
        sourceKind === "quality_control"
          ? index % 5 === 0
            ? "critical"
            : index % 2 === 0
              ? "high"
              : "medium"
          : getSeverityForLogistics(exceptionType, 300 + index * 17);

      await tx`
        insert into v3_exception_tickets (
          id,
          external_code,
          source_kind,
          exception_type,
          exception_subtype,
          severity,
          status,
          hold_status,
          reporter_name,
          reporter_role,
          current_approver_role,
          amount,
          description,
          decision,
          resolution_type,
          resubmit_count,
          max_resubmit_count,
          version,
          source_request_id,
          related_scan_key,
          snapshot_sync_mode,
          snapshot_synced_at,
          sla_due_at,
          hold_due_at,
          executed_at,
          completed_at
        )
        values (
          ${crypto.randomUUID()},
          ${snapshot.externalCode},
          ${sourceKind},
          ${exceptionType},
          ${exceptionType},
          ${severity},
          ${status},
          ${sourceKind === "quality_control" ? (status === "fast_released" ? "fast_released" : status === "completed" ? "resolved" : "locked") : "none"},
          ${`示例用户-${(index % 9) + 1}`},
          'reporter',
          ${status === "pending_level1" ? "level1_approver" : status === "pending_level2" ? "level2_approver" : null},
          ${sourceKind === "quality_control" ? 0 : 300 + index * 17},
          ${`示例工单 ${index + 1}：${exceptionType}`},
          ${status === "rejected" ? "请补充证明材料" : ""},
          ${status === "completed" || status === "fast_released" ? mapDefaultResolution(sourceKind, exceptionType) : null},
          ${status === "rejected" ? 1 : 0},
          ${sqlConfig.maxResubmitCount},
          1,
          ${`seed-${index + 1}`},
          ${sourceKind === "quality_control" ? `BATCH-${index % 30}-SKU-${snapshot.skuCode}` : null},
          'local_snapshot',
          now(),
          ${addMinutes(new Date(), 60)},
          ${sourceKind === "quality_control" ? addMinutes(new Date(), 30) : null},
          ${status === "completed" || status === "fast_released" ? new Date().toISOString() : null},
          ${status === "completed" || status === "fast_released" ? new Date().toISOString() : null}
        )
      `;
      created += 1;
    }
  });

  return { created, message: "已生成示例工单与快照数据。" };
}
