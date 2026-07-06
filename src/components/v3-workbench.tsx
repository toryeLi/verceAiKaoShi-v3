"use client";

import { useDeferredValue, useEffect, useEffectEvent, useState, useTransition } from "react";

import type {
  DashboardPayload,
  ResolutionType,
  SyncLog,
  TicketDetailPayload,
  UserRole,
  V3Ticket,
  WorkflowConfig,
} from "@/types/v3";

type TicketListPayload = {
  items: V3Ticket[];
  total: number;
  page: number;
  pageSize: number;
};

type Toast = {
  kind: "success" | "error" | "info";
  message: string;
};

type Section = "dashboard" | "tickets" | "logistics" | "qc" | "config" | "monitor";

type TicketAction = "approve" | "reject" | "resubmit" | "fast_release";

type PendingConfirmation = {
  action: TicketAction;
  title: string;
  description: string;
};

type TimelineItem = {
  id: string;
  kind: "approval" | "inventory" | "compensation" | "scan";
  title: string;
  meta: string;
  note: string;
  createdAt: string;
};

const ROLE_OPTIONS: Array<{ label: string; value: UserRole }> = [
  { label: "上报人", value: "reporter" },
  { label: "一审审批人", value: "level1_approver" },
  { label: "二审审批人", value: "level2_approver" },
  { label: "品控主管", value: "qc_manager" },
];

const RESOLUTION_OPTIONS: Array<{ label: string; value: ResolutionType }> = [
  { label: "客户理赔", value: "compensate_customer" },
  { label: "重新发货", value: "reship" },
  { label: "退货入库", value: "return_to_inventory" },
  { label: "放行货物", value: "release_goods" },
  { label: "退回供应商", value: "return_supplier" },
  { label: "重新采购", value: "repurchase" },
  { label: "降级处理", value: "downgrade_sale" },
  { label: "人工跟进", value: "manual_followup" },
];

function buildHeaders(name: string, role: UserRole) {
  const normalizedName = name.replace(/[\r\n]+/g, " ").trim();
  return {
    "Content-Type": "application/json",
    "x-user-name": encodeURIComponent(normalizedName),
    "x-user-role": role,
  };
}

function formatRole(role: UserRole | null) {
  if (role === "reporter") {
    return "上报人";
  }
  if (role === "level1_approver") {
    return "一审审批人";
  }
  if (role === "level2_approver") {
    return "二审审批人";
  }
  if (role === "qc_manager") {
    return "品控主管";
  }
  return "-";
}

function formatSourceKind(sourceKind: V3Ticket["sourceKind"]) {
  return sourceKind === "quality_control" ? "品控扫描" : "物流上报";
}

function formatExceptionType(exceptionType: V3Ticket["exceptionType"]) {
  const map: Record<V3Ticket["exceptionType"], string> = {
    lost: "丢件",
    damaged: "破损",
    rejected_by_customer: "客户拒收",
    delivery_timeout: "超时未签收",
    address_error: "地址错误",
    quantity_mismatch: "数量不符",
    appearance_damage: "外观破损",
    spec_mismatch: "规格不符",
    label_error: "标签错误",
    batch_abnormal: "批次异常",
  };
  return map[exceptionType] ?? exceptionType;
}

function formatSnapshotSource(source: TicketDetailPayload["snapshotSource"]) {
  return source === "realtime_v2" ? "实时拉取 V2" : "本地快照";
}

function formatStatus(status: V3Ticket["status"]) {
  const map: Record<V3Ticket["status"], string> = {
    pending_level1: "待一审",
    pending_level2: "待二审",
    rejected: "已驳回",
    executing: "执行中",
    completed: "已完成",
    fast_released: "误判放行",
    timed_out_closed: "超时关闭",
  };
  return map[status];
}

function formatHoldStatus(status: V3Ticket["holdStatus"]) {
  const map: Record<V3Ticket["holdStatus"], string> = {
    none: "未锁定",
    locked: "已暂扣",
    escalated: "已升级",
    fast_released: "快速放行",
    resolved: "已解锁",
  };
  return map[status];
}

function formatTime(value: string | null | undefined) {
  if (!value) {
    return "-";
  }
  return value.slice(0, 19).replace("T", " ");
}

function formatResolutionType(value: ResolutionType | null) {
  const match = RESOLUTION_OPTIONS.find((item) => item.value === value);
  return match?.label ?? "-";
}

function formatApprovalAction(action: string) {
  const map: Record<string, string> = {
    approve: "审批通过",
    reject: "驳回",
    resubmit: "重新提交",
    fast_release: "误判放行",
    auto_escalate: "系统升级",
    auto_close: "系统关闭",
  };
  return map[action] ?? action;
}

function formatInventoryEventType(
  eventType: "restock" | "reship" | "supplier_return" | "repurchase" | "release",
) {
  const map = {
    restock: "回库",
    reship: "重新发货",
    supplier_return: "退供应商",
    repurchase: "重新采购",
    release: "释放货物",
  };
  return map[eventType];
}

function formatCompensationDirection(direction: "customer_compensation" | "supplier_recovery") {
  return direction === "customer_compensation" ? "客户赔付" : "供应商追偿";
}

function getStatusTone(status: V3Ticket["status"]) {
  const map: Record<V3Ticket["status"], string> = {
    pending_level1: "warning",
    pending_level2: "danger",
    rejected: "muted",
    executing: "info",
    completed: "success",
    fast_released: "accent",
    timed_out_closed: "muted",
  };
  return map[status];
}

function getSeverityTone(severity: V3Ticket["severity"]) {
  const map: Record<V3Ticket["severity"], string> = {
    low: "neutral",
    medium: "warning",
    high: "danger",
    critical: "danger",
  };
  return map[severity];
}

function getActionLabel(action: TicketAction) {
  const map: Record<TicketAction, string> = {
    approve: "审批通过",
    reject: "驳回工单",
    resubmit: "重新提交",
    fast_release: "误判放行",
  };
  return map[action];
}

function getActionBlockReason(
  ticket: V3Ticket | null,
  actorName: string,
  actorRole: UserRole,
  action: TicketAction,
) {
  if (!ticket) {
    return "请先选择工单。";
  }

  if ((action === "approve" || action === "reject") && actorName === ticket.reporterName) {
    return "上报人不能审批自己提交的工单。";
  }

  if (action === "approve" || action === "reject") {
    if (ticket.status === "pending_level1" && actorRole !== "level1_approver") {
      return "当前工单处于一审阶段，仅一审审批人可处理。";
    }
    if (ticket.status === "pending_level2" && actorRole !== "level2_approver") {
      return "当前工单处于二审阶段，仅二审审批人可处理。";
    }
    if (ticket.status !== "pending_level1" && ticket.status !== "pending_level2") {
      return "当前工单不在待审批状态。";
    }
  }

  if (action === "resubmit") {
    if (ticket.reporterName !== actorName) {
      return "仅上报人本人可以重新提交。";
    }
    if (ticket.status !== "rejected") {
      return "仅已驳回工单允许重新提交。";
    }
    if (ticket.resubmitCount >= ticket.maxResubmitCount) {
      return "已达到重新提交次数上限。";
    }
  }

  if (action === "fast_release") {
    if (ticket.sourceKind !== "quality_control") {
      return "快速放行仅适用于品控异常工单。";
    }
    if (actorRole !== "qc_manager") {
      return "仅品控主管可执行误判快速放行。";
    }
    if (!["pending_level1", "pending_level2", "rejected"].includes(ticket.status)) {
      return "当前工单状态不允许快速放行。";
    }
  }

  return null;
}

export function V3Workbench() {
  const [activeSection, setActiveSection] = useState<Section>("dashboard");
  const [actorName, setActorName] = useState("演示上报人");
  const [actorRole, setActorRole] = useState<UserRole>("reporter");
  const [toast, setToast] = useState<Toast | null>(null);

  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  const [ticketList, setTicketList] = useState<TicketListPayload>({
    items: [],
    total: 0,
    page: 1,
    pageSize: 12,
  });
  const [selectedTicketId, setSelectedTicketId] = useState("");
  const [ticketDetail, setTicketDetail] = useState<TicketDetailPayload | null>(null);
  const [monitorLogs, setMonitorLogs] = useState<SyncLog[]>([]);
  const [config, setConfig] = useState<WorkflowConfig | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const [qcRules, setQcRules] = useState<
    Array<{
      id: string;
      name: string;
      subtype: string;
      severity: string;
      holdTimeoutMinutes: number;
      directToLevel2: boolean;
      enabled: boolean;
    }>
  >([]);

  const [keyword, setKeyword] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sourceFilter, setSourceFilter] = useState("");
  const deferredKeyword = useDeferredValue(keyword);

  const [logisticsForm, setLogisticsForm] = useState({
    externalCode: "",
    exceptionType: "lost",
    amount: "600",
    description: "",
  });
  const [qcForm, setQcForm] = useState({
    externalCode: "",
    batchCode: "",
    skuCode: "",
    expectedQuantity: "10",
    scannedQuantity: "8",
    damageLevel: "0",
    specMatch: true,
    labelMatch: true,
    operatorName: "扫描员A",
    deviceCode: "PDA-01",
  });
  const [actionComment, setActionComment] = useState("");
  const [actionResolution, setActionResolution] = useState<ResolutionType>("compensate_customer");

  const [isDashboardPending, startDashboardTransition] = useTransition();
  const [isTicketPending, startTicketTransition] = useTransition();
  const [isDetailPending, startDetailTransition] = useTransition();
  const [isActionPending, startActionTransition] = useTransition();
  const [isConfigPending, startConfigTransition] = useTransition();
  const [isSeedPending, startSeedTransition] = useTransition();
  const [isLogisticsPending, startLogisticsTransition] = useTransition();
  const [isQcPending, startQcTransition] = useTransition();

  useEffect(() => {
    if (!toast) {
      return;
    }
    const timer = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(timer);
  }, [toast]);

  async function refreshAll() {
    await Promise.all([refreshDashboard(), refreshTickets(1), refreshConfig(), refreshMonitor()]);
  }

  async function refreshDashboard() {
    startDashboardTransition(async () => {
      try {
        const response = await fetch("/api/dashboard", { cache: "no-store" });
        const data = (await response.json()) as DashboardPayload & { message?: string };
        if (!response.ok) {
          throw new Error(data.message ?? "加载概览失败");
        }
        setDashboard(data);
      } catch (error) {
        const message = error instanceof Error ? error.message : "加载概览失败";
        setToast({ kind: "error", message });
      }
    });
  }

  async function refreshTickets(
    page = 1,
    nextKeyword = keyword,
    nextStatus = statusFilter,
    nextSource = sourceFilter,
  ) {
    startTicketTransition(async () => {
      try {
        const params = new URLSearchParams({
          page: String(page),
          pageSize: String(ticketList.pageSize),
          keyword: nextKeyword,
          status: nextStatus,
          sourceKind: nextSource,
        });
        const response = await fetch(`/api/tickets?${params.toString()}`, { cache: "no-store" });
        const data = (await response.json()) as TicketListPayload & { message?: string };
        if (!response.ok) {
          throw new Error(data.message ?? "加载工单失败");
        }
        setTicketList(data);
        const currentSelectedExists = data.items.some((item) => item.id === selectedTicketId);
        if ((!selectedTicketId || !currentSelectedExists) && data.items[0]) {
          setSelectedTicketId(data.items[0].id);
          void refreshTicketDetail(data.items[0].id);
        }
        if (data.items.length === 0) {
          setSelectedTicketId("");
          setTicketDetail(null);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "加载工单失败";
        setToast({ kind: "error", message });
      }
    });
  }

  async function refreshTicketDetail(id: string) {
    startDetailTransition(async () => {
      try {
        const response = await fetch(`/api/tickets/${id}`, { cache: "no-store" });
        const data = (await response.json()) as { item?: TicketDetailPayload; message?: string };
        if (!response.ok || !data.item) {
          throw new Error(data.message ?? "加载详情失败");
        }
        setTicketDetail(data.item);
        setSelectedTicketId(id);
        setActionResolution((data.item.ticket.resolutionType as ResolutionType | null) ?? "compensate_customer");
      } catch (error) {
        const message = error instanceof Error ? error.message : "加载详情失败";
        setToast({ kind: "error", message });
      }
    });
  }

  async function refreshMonitor() {
    try {
      const response = await fetch("/api/monitor", { cache: "no-store" });
      const data = (await response.json()) as { items?: SyncLog[]; message?: string };
      if (!response.ok) {
        throw new Error(data.message ?? "加载监控失败");
      }
      setMonitorLogs(data.items ?? []);
    } catch (error) {
      const message = error instanceof Error ? error.message : "加载监控失败";
      setToast({ kind: "error", message });
    }
  }

  async function refreshConfig() {
    startConfigTransition(async () => {
      try {
        const response = await fetch("/api/config", { cache: "no-store" });
        const data = (await response.json()) as {
          config?: WorkflowConfig;
          qcRules?: Array<{
            id: string;
            name: string;
            subtype: string;
            severity: string;
            holdTimeoutMinutes: number;
            directToLevel2: boolean;
            enabled: boolean;
          }>;
          message?: string;
        };
        if (!response.ok || !data.config) {
          throw new Error(data.message ?? "读取配置失败");
        }
        setConfig(data.config);
        setQcRules(data.qcRules ?? []);
      } catch (error) {
        const message = error instanceof Error ? error.message : "读取配置失败";
        setToast({ kind: "error", message });
      }
    });
  }

  async function submitLogisticsTicket() {
    if (!logisticsForm.externalCode.trim()) {
      setToast({ kind: "error", message: "请先填写运单号。" });
      return;
    }

    startLogisticsTransition(async () => {
      try {
        const response = await fetch("/api/tickets", {
          method: "POST",
          headers: buildHeaders(actorName, actorRole),
          body: JSON.stringify({
            externalCode: logisticsForm.externalCode,
            exceptionType: logisticsForm.exceptionType,
            amount: Number(logisticsForm.amount),
            description: logisticsForm.description,
          }),
        });
        const data = (await response.json()) as {
          item?: { ticket: V3Ticket; requestId?: string } | TicketDetailPayload;
          message?: string;
        };
        if (!response.ok) {
          throw new Error(data.message ?? "创建物流异常失败");
        }
        setToast({ kind: "success", message: "物流异常工单已创建，并完成 V2 实时校验。" });
        setLogisticsForm({ externalCode: "", exceptionType: "lost", amount: "600", description: "" });
        setActiveSection("tickets");
        const ticketId = (data.item as { ticket?: V3Ticket } | TicketDetailPayload | undefined)?.ticket?.id;
        if (ticketId) {
          setSelectedTicketId(ticketId);
          void refreshTicketDetail(ticketId);
        }
        void refreshTickets(1);
        void refreshDashboard();
        void refreshMonitor();
      } catch (error) {
        const message = error instanceof Error ? error.message : "创建物流异常失败";
        setToast({ kind: "error", message });
      }
    });
  }

  async function submitQc() {
    if (!qcForm.externalCode.trim() || !qcForm.batchCode.trim() || !qcForm.skuCode.trim()) {
      setToast({ kind: "error", message: "运单号、批次号和 SKU 不能为空。" });
      return;
    }

    startQcTransition(async () => {
      try {
        const response = await fetch("/api/scan", {
          method: "POST",
          headers: buildHeaders(actorName, actorRole),
          body: JSON.stringify({
            externalCode: qcForm.externalCode,
            batchCode: qcForm.batchCode,
            skuCode: qcForm.skuCode,
            expectedQuantity: Number(qcForm.expectedQuantity),
            scannedQuantity: Number(qcForm.scannedQuantity),
            damageLevel: Number(qcForm.damageLevel),
            specMatch: qcForm.specMatch,
            labelMatch: qcForm.labelMatch,
            operatorName: qcForm.operatorName,
            deviceCode: qcForm.deviceCode,
          }),
        });
        const data = (await response.json()) as { ticket?: TicketDetailPayload | null; message?: string };
        if (!response.ok) {
          throw new Error(data.message ?? "提交扫描失败");
        }
        if (data.ticket?.ticket?.id) {
          setToast({ kind: "success", message: "扫描命中品控规则，已创建或复用异常工单。" });
          setActiveSection("tickets");
          await refreshAll();
          void refreshTicketDetail(data.ticket.ticket.id);
        } else {
          setToast({ kind: "success", message: "扫描通过，未命中品控规则。" });
          await refreshDashboard();
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "提交扫描失败";
        setToast({ kind: "error", message });
      }
    });
  }

  function requestActionConfirmation(action: TicketAction) {
    const blockReason = getActionBlockReason(ticketDetail?.ticket ?? null, actorName, actorRole, action);
    if (blockReason) {
      setToast({ kind: "info", message: blockReason });
      return;
    }

    if ((action === "reject" || action === "fast_release" || action === "resubmit") && !actionComment.trim()) {
      setToast({ kind: "info", message: "请先填写操作说明。" });
      return;
    }

    const titleMap: Record<TicketAction, string> = {
      approve: "确认审批通过",
      reject: "确认驳回工单",
      resubmit: "确认重新提交",
      fast_release: "确认误判快速放行",
    };

    const descriptionMap: Record<TicketAction, string> = {
      approve: `将按“${RESOLUTION_OPTIONS.find((item) => item.value === actionResolution)?.label ?? actionResolution}”执行联动，并写入审批记录。`,
      reject: "驳回后工单将回到上报人，等待补充材料后重新提交。",
      resubmit: "重新提交后会重新进入审批队列，并累计重提次数。",
      fast_release: "该操作会绕过常规审批直接释放品控锁定，必须保留书面说明。",
    };

    setPendingConfirmation({
      action,
      title: titleMap[action],
      description: descriptionMap[action],
    });
  }

  async function submitAction(action: TicketAction) {
    if (!ticketDetail) {
      return;
    }
    startActionTransition(async () => {
      try {
        const response = await fetch(`/api/tickets/${ticketDetail.ticket.id}/actions`, {
          method: "POST",
          headers: buildHeaders(actorName, actorRole),
          body: JSON.stringify({
            action,
            comment: actionComment,
            expectedVersion: ticketDetail.ticket.version,
            resolutionType: actionResolution,
            actionKey: crypto.randomUUID(),
          }),
        });
        const data = (await response.json()) as { item?: TicketDetailPayload; message?: string };
        if (!response.ok || !data.item) {
          throw new Error(data.message ?? "操作失败");
        }
        setTicketDetail(data.item);
        setActionComment("");
        setPendingConfirmation(null);
        setToast({ kind: "success", message: "工单动作已写入审批记录。" });
        await refreshAll();
      } catch (error) {
        const message = error instanceof Error ? error.message : "操作失败";
        setToast({ kind: "error", message });
      }
    });
  }

  async function saveConfig() {
    if (!config) {
      return;
    }
    startConfigTransition(async () => {
      try {
        const response = await fetch("/api/config", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(config),
        });
        const data = (await response.json()) as { message?: string };
        if (!response.ok) {
          throw new Error(data.message ?? "保存配置失败");
        }
        setToast({ kind: "success", message: "审批阈值与超时配置已保存。" });
        await refreshConfig();
      } catch (error) {
        const message = error instanceof Error ? error.message : "保存配置失败";
        setToast({ kind: "error", message });
      }
    });
  }

  async function generateSeed() {
    startSeedTransition(async () => {
      try {
        const response = await fetch("/api/seed", { method: "POST" });
        const data = (await response.json()) as { message?: string };
        if (!response.ok) {
          throw new Error(data.message ?? "生成种子数据失败");
        }
        setToast({ kind: "success", message: data.message ?? "种子数据已生成。" });
        await refreshAll();
      } catch (error) {
        const message = error instanceof Error ? error.message : "生成种子数据失败";
        setToast({ kind: "error", message });
      }
    });
  }

  const onInitialLoad = useEffectEvent(() => {
    void refreshAll();
  });

  const onFilterChange = useEffectEvent((nextKeyword: string, nextStatus: string, nextSource: string) => {
    void refreshTickets(1, nextKeyword, nextStatus, nextSource);
  });

  useEffect(() => {
    onInitialLoad();
  }, []);

  useEffect(() => {
    onFilterChange(deferredKeyword, statusFilter, sourceFilter);
  }, [deferredKeyword, statusFilter, sourceFilter]);

  const selectedTicket = ticketDetail?.ticket ?? null;
  const totalPages = Math.max(1, Math.ceil(ticketList.total / ticketList.pageSize));
  const approveBlockReason = getActionBlockReason(selectedTicket, actorName, actorRole, "approve");
  const rejectBlockReason = getActionBlockReason(selectedTicket, actorName, actorRole, "reject");
  const resubmitBlockReason = getActionBlockReason(selectedTicket, actorName, actorRole, "resubmit");
  const fastReleaseBlockReason = getActionBlockReason(selectedTicket, actorName, actorRole, "fast_release");
  const actionStates = [
    { key: "approve" as const, label: getActionLabel("approve"), reason: approveBlockReason },
    { key: "reject" as const, label: getActionLabel("reject"), reason: rejectBlockReason },
    { key: "resubmit" as const, label: getActionLabel("resubmit"), reason: resubmitBlockReason },
    { key: "fast_release" as const, label: getActionLabel("fast_release"), reason: fastReleaseBlockReason },
  ];
  const availableActionLabels = actionStates
    .filter((item) => !item.reason)
    .map((item) => item.label);
  const timelineItems: TimelineItem[] = ticketDetail
    ? [
        ...ticketDetail.approvals.map((item) => ({
          id: `approval-${item.id}`,
          kind: "approval" as const,
          title: formatApprovalAction(item.action),
          meta: `${item.actorName} / ${formatRole(item.actorRole)} / ${item.stage}`,
          note: item.comment || `版本 ${item.expectedVersion} -> ${item.nextVersion}`,
          createdAt: item.createdAt,
        })),
        ...ticketDetail.inventoryEvents.map((item) => ({
          id: `inventory-${item.id}`,
          kind: "inventory" as const,
          title: formatInventoryEventType(item.eventType),
          meta: `SKU ${item.skuCode || "-"} / 批次 ${item.batchCode || "-"} / 数量 ${item.quantity}`,
          note: item.note,
          createdAt: item.createdAt,
        })),
        ...ticketDetail.compensations.map((item) => ({
          id: `compensation-${item.id}`,
          kind: "compensation" as const,
          title: formatCompensationDirection(item.direction),
          meta: `金额 ${item.amount} / 状态 ${item.status}`,
          note: item.note,
          createdAt: item.createdAt,
        })),
        ...ticketDetail.scanRecords.map((item) => ({
          id: `scan-${item.id}`,
          kind: "scan" as const,
          title: item.result === "exception" ? "品控异常扫描" : "品控通过扫描",
          meta: `批次 ${item.batchCode} / SKU ${item.skuCode} / 实扫 ${item.scannedQuantity}/${item.expectedQuantity}`,
          note:
            item.ruleHits.length > 0
              ? item.ruleHits.map((rule) => rule.reason).join("；")
              : `操作人 ${item.operatorName} / 设备 ${item.deviceCode}`,
          createdAt: item.createdAt,
        })),
      ].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    : [];

  return (
    <div className="app-frame">
      <header className="app-topbar">
        <div className="brand-block">
          <div className="brand-logo">V3</div>
          <div className="brand-meta">
            <strong>运单异常审批中心</strong>
            <span>独立部署 · V2 实时接口联动</span>
          </div>
        </div>
        <div className="topbar-actions">
          <input value={actorName} onChange={(event) => setActorName(event.target.value)} placeholder="当前操作人" />
          <select value={actorRole} onChange={(event) => setActorRole(event.target.value as UserRole)}>
            {ROLE_OPTIONS.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <button className="ghost-button" type="button" onClick={() => void refreshAll()}>
            全量刷新
          </button>
          <button className="primary-button" type="button" disabled={isSeedPending} onClick={() => void generateSeed()}>
            {isSeedPending ? "生成中..." : "生成 200+ 示例工单"}
          </button>
        </div>
      </header>

      <div className="app-body">
        <aside className="app-sidebar">
          <div className="sidebar-head">
            <span>V3 工作台</span>
          </div>
          <div className="sidebar-menu">
            {[
              ["dashboard", "概览看板"],
              ["tickets", "工单中心"],
              ["logistics", "物流异常上报"],
              ["qc", "品控扫描"],
              ["config", "审批配置"],
              ["monitor", "同步监控"],
            ].map(([key, label]) => (
              <button
                key={key}
                className={`sidebar-item ${activeSection === key ? "active" : ""}`}
                type="button"
                onClick={() => setActiveSection(key as Section)}
              >
                {label}
              </button>
            ))}
          </div>
        </aside>

        <main className="app-main">
          <div className="page-shell">
            <section className="workspace-toolbar">
              <div className="toolbar-title">
                <div className="eyebrow">Waybill Lifecycle V3</div>
                <h1>异常工单、品控暂扣与分级审批一体化</h1>
                <p className="hero-copy">
                  V3 持有自己的数据库，但运单真实性只以 V2 实时接口为准。工单详情同时显示实时来源与本地快照。
                </p>
              </div>
              <div className="toolbar-actions">
                <span className="toolbar-chip">当前角色：{ROLE_OPTIONS.find((item) => item.value === actorRole)?.label}</span>
                <span className="toolbar-chip">当前操作人：{actorName}</span>
                <span className="toolbar-chip">
                  看板状态：{isDashboardPending || isTicketPending || isDetailPending ? "刷新中" : "已同步"}
                </span>
              </div>
            </section>

            {activeSection === "dashboard" ? (
              <div className="workspace-content">
                <div className="workspace-main">
                  <section className="panel">
                    <div className="panel-header">
                      <div>
                        <h2>业务总览</h2>
                        <p>自动升级、一审/二审积压、品控锁定与最近接口调用状态。</p>
                      </div>
                    </div>
                    <div className="summary-grid summary-grid-wide">
                      <div className="summary-card"><span>工单总量</span><strong>{dashboard?.stats.totalTickets ?? 0}</strong></div>
                      <div className="summary-card"><span>待一审</span><strong>{dashboard?.stats.pendingLevel1 ?? 0}</strong></div>
                      <div className="summary-card"><span>待二审</span><strong>{dashboard?.stats.pendingLevel2 ?? 0}</strong></div>
                      <div className="summary-card"><span>已完成</span><strong>{dashboard?.stats.completedTickets ?? 0}</strong></div>
                      <div className="summary-card"><span>锁定批次</span><strong>{dashboard?.stats.lockedBatches ?? 0}</strong></div>
                      <div className="summary-card"><span>7 日同步成功率</span><strong>{dashboard?.stats.syncSuccessRate ?? 0}%</strong></div>
                    </div>
                  </section>

                  <section className="panel">
                    <div className="panel-header">
                      <div>
                        <h2>最近工单</h2>
                        <p>快速查看来源、状态与审批责任层级。</p>
                      </div>
                    </div>
                    <div className="table-shell">
                      <table className="history-table">
                        <thead>
                          <tr>
                            <th>运单号</th>
                            <th>来源</th>
                            <th>异常类型</th>
                            <th>状态</th>
                            <th>当前审批角色</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(dashboard?.recentTickets ?? []).map((item) => (
                            <tr key={item.id}>
                              <td>{item.externalCode}</td>
                              <td>{item.sourceKind === "quality_control" ? "品控扫描" : "物流上报"}</td>
                              <td>{formatExceptionType(item.exceptionType)}</td>
                              <td>{item.status}</td>
                              <td>{item.currentApproverRole ?? "-"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </div>

                <aside className="status-dock">
                  <div className="status-dock-head">
                    <span>V2 接口日志</span>
                    <strong>最近 8 次</strong>
                  </div>
                  <div className="status-dock-grid">
                    {(dashboard?.recentSyncLogs ?? []).map((item) => (
                      <div key={item.id} className="stat-card status-card-compact">
                        <span>{item.endpoint}</span>
                        <strong>{item.success ? "成功" : "失败"}</strong>
                        <small>{item.requestId}</small>
                      </div>
                    ))}
                  </div>
                </aside>
              </div>
            ) : null}

            {activeSection === "tickets" ? (
              <div className="workspace-content">
                <div className="workspace-main">
                  <section className="panel">
                    <div className="panel-header">
                      <div>
                        <h2>工单列表</h2>
                        <p>支持按状态、来源和关键字筛选。每次进入都会先跑自动升级逻辑。</p>
                      </div>
                    </div>
                    <div className="history-filters">
                      <input value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder="运单号 / 上报人 / 描述" />
                      <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                        <option value="">全部状态</option>
                        <option value="pending_level1">待一审</option>
                        <option value="pending_level2">待二审</option>
                        <option value="rejected">已驳回</option>
                        <option value="completed">已完成</option>
                        <option value="fast_released">误判放行</option>
                        <option value="timed_out_closed">超时关闭</option>
                      </select>
                      <select value={sourceFilter} onChange={(event) => setSourceFilter(event.target.value)}>
                        <option value="">全部来源</option>
                        <option value="logistics">物流异常</option>
                        <option value="quality_control">品控异常</option>
                      </select>
                    </div>
                    <div className="table-shell">
                      <table className="history-table">
                        <thead>
                          <tr>
                            <th>运单号</th>
                            <th>来源</th>
                            <th>异常类型</th>
                            <th>状态</th>
                            <th>金额</th>
                            <th>上报人</th>
                          </tr>
                        </thead>
                        <tbody>
                          {ticketList.items.map((item) => (
                            <tr
                              key={item.id}
                              className={selectedTicketId === item.id ? "row-active" : ""}
                              onClick={() => void refreshTicketDetail(item.id)}
                            >
                              <td>{item.externalCode}</td>
                              <td>{formatSourceKind(item.sourceKind)}</td>
                              <td>{formatExceptionType(item.exceptionType)}</td>
                              <td>{formatStatus(item.status)}</td>
                              <td>{item.amount}</td>
                              <td>{item.reporterName}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <div className="pagination">
                      <span className="muted-text">共 {ticketList.total} 条，当前第 {ticketList.page} / {totalPages} 页</span>
                      <button
                        className="ghost-button"
                        type="button"
                        disabled={ticketList.page <= 1}
                        onClick={() => void refreshTickets(ticketList.page - 1)}
                      >
                        上一页
                      </button>
                      <button
                        className="ghost-button"
                        type="button"
                        disabled={ticketList.page >= totalPages}
                        onClick={() => void refreshTickets(ticketList.page + 1)}
                      >
                        下一页
                      </button>
                    </div>
                  </section>
                </div>

                <aside className="status-dock detail-dock">
                  <div className="status-dock-head">
                    <span>工单详情</span>
                    <strong>{isDetailPending ? "加载中" : selectedTicket?.status ?? "未选择"}</strong>
                  </div>
                  {selectedTicket ? (
                    <div className="detail-grid">
                      <div className="detail-block">
                        <h3>{selectedTicket.externalCode}</h3>
                        <p>{selectedTicket.description || "无描述"}</p>
                        <div className="tag-row">
                          <span className={`status-pill status-pill-${getStatusTone(selectedTicket.status)}`}>
                            {formatStatus(selectedTicket.status)}
                          </span>
                          <span className={`status-pill status-pill-${getSeverityTone(selectedTicket.severity)}`}>
                            {selectedTicket.severity.toUpperCase()}
                          </span>
                          <span className="tag-chip">{formatSourceKind(selectedTicket.sourceKind)}</span>
                          <span className="tag-chip">{formatResolutionType(selectedTicket.resolutionType)}</span>
                          <span className="tag-chip">版本 {selectedTicket.version}</span>
                          <span className="tag-chip">{formatHoldStatus(selectedTicket.holdStatus)}</span>
                        </div>
                      </div>

                      <div className="detail-block detail-metrics detail-metrics-wide">
                        <div className="mini-stat">
                          <span>当前状态</span>
                          <strong>{formatStatus(selectedTicket.status)}</strong>
                        </div>
                        <div className="mini-stat">
                          <span>审批角色</span>
                          <strong>{formatRole(selectedTicket.currentApproverRole)}</strong>
                        </div>
                        <div className="mini-stat">
                          <span>重提次数</span>
                          <strong>
                            {selectedTicket.resubmitCount} / {selectedTicket.maxResubmitCount}
                          </strong>
                        </div>
                        <div className="mini-stat">
                          <span>来源请求</span>
                          <strong className="truncate">{selectedTicket.sourceRequestId || "-"}</strong>
                        </div>
                        <div className="mini-stat">
                          <span>允许动作</span>
                          <strong className="metric-wrap">
                            {availableActionLabels.length > 0 ? availableActionLabels.join(" / ") : "无"}
                          </strong>
                        </div>
                        <div className="mini-stat">
                          <span>快照同步</span>
                          <strong>{formatTime(selectedTicket.snapshotSyncedAt)}</strong>
                        </div>
                        <div className="mini-stat">
                          <span>SLA 截止</span>
                          <strong>{formatTime(selectedTicket.slaDueAt)}</strong>
                        </div>
                        <div className="mini-stat">
                          <span>暂扣截止</span>
                          <strong>{formatTime(selectedTicket.holdDueAt)}</strong>
                        </div>
                      </div>

                      <div className="detail-block">
                        <h4>运单快照</h4>
                        <p>来源：{formatSnapshotSource(ticketDetail?.snapshotSource ?? "local_snapshot")}</p>
                        <p>运单状态：{ticketDetail?.snapshot?.waybillStatus || "-"}</p>
                        <p>
                          金额：
                          {ticketDetail?.snapshot ? ticketDetail.snapshot.amount.toFixed(2) : "-"}
                        </p>
                        <p>
                          发件：
                          {ticketDetail?.snapshot?.senderName ||
                            ticketDetail?.snapshot?.senderStore ||
                            "-"}
                        </p>
                        <p>
                          收件：
                          {ticketDetail?.snapshot?.receiverName ||
                            ticketDetail?.snapshot?.receiverStore ||
                            "-"}
                        </p>
                        <p>SKU：{ticketDetail?.snapshot?.skuName || "-"}</p>
                        <p>数量：{ticketDetail?.snapshot?.skuQuantity ?? "-"}</p>
                        <p>地址：{ticketDetail?.snapshot?.receiverAddress || "-"}</p>
                        <p>来源更新时间：{formatTime(ticketDetail?.snapshot?.sourceUpdatedAt ?? null)}</p>
                        <p>快照同步时间：{formatTime(ticketDetail?.snapshot?.syncedAt ?? null)}</p>
                        <p className="muted-text">
                          {ticketDetail?.snapshotSource === "realtime_v2"
                            ? "本次详情使用了 V2 实时数据，运单状态与运单信息以 V2 为准。"
                            : "当前展示的是 V3 本地只读快照，V2 不可用时用于降级展示，运单状态仍以 V2 为准。"}
                        </p>
                      </div>

                      <div className="detail-block">
                        <h4>审批动作</h4>
                        <div className="action-state-list">
                          {actionStates.map((item) => (
                            <div
                              key={item.key}
                              className={`action-state ${item.reason ? "action-state-blocked" : "action-state-ready"}`}
                            >
                              <div className="action-state-head">
                                <strong>{item.label}</strong>
                                <span>{item.reason ? "不可执行" : "可执行"}</span>
                              </div>
                              <p>{item.reason ?? "当前角色、状态与权限均满足要求。"}</p>
                            </div>
                          ))}
                        </div>
                        <div className="action-notes">
                          <p>当前操作人：{actorName}</p>
                          <p>当前角色：{formatRole(actorRole)}</p>
                        </div>
                        <select value={actionResolution} onChange={(event) => setActionResolution(event.target.value as ResolutionType)}>
                          {RESOLUTION_OPTIONS.map((item) => (
                            <option key={item.value} value={item.value}>
                              {item.label}
                            </option>
                          ))}
                        </select>
                        <textarea value={actionComment} onChange={(event) => setActionComment(event.target.value)} rows={4} placeholder="审批意见 / 驳回原因 / 快速放行说明" />
                        {approveBlockReason || rejectBlockReason || resubmitBlockReason || fastReleaseBlockReason ? (
                          <div className="warning-inline">
                            <strong>当前权限/状态限制</strong>
                            <p>
                              {approveBlockReason ||
                                rejectBlockReason ||
                                resubmitBlockReason ||
                                fastReleaseBlockReason}
                            </p>
                          </div>
                        ) : (
                          <div className="info-inline">
                            <strong>操作说明</strong>
                            <p>审批类动作会先二次确认，再提交版本号与 actionKey，避免并发冲突和重复提交。</p>
                          </div>
                        )}
                        <div className="button-row">
                          <button
                            className="primary-button"
                            type="button"
                            title={approveBlockReason ?? "审批通过"}
                            disabled={isActionPending || Boolean(approveBlockReason)}
                            onClick={() => requestActionConfirmation("approve")}
                          >
                            审批通过
                          </button>
                          <button
                            className="ghost-button"
                            type="button"
                            title={rejectBlockReason ?? "驳回工单"}
                            disabled={isActionPending || Boolean(rejectBlockReason)}
                            onClick={() => requestActionConfirmation("reject")}
                          >
                            驳回
                          </button>
                          <button
                            className="ghost-button"
                            type="button"
                            title={resubmitBlockReason ?? "重新提交"}
                            disabled={isActionPending || Boolean(resubmitBlockReason)}
                            onClick={() => requestActionConfirmation("resubmit")}
                          >
                            重新提交
                          </button>
                          <button
                            className="ghost-button"
                            type="button"
                            title={fastReleaseBlockReason ?? "误判快速放行"}
                            disabled={isActionPending || Boolean(fastReleaseBlockReason)}
                            onClick={() => requestActionConfirmation("fast_release")}
                          >
                            误判快速放行
                          </button>
                        </div>
                      </div>

                      <div className="detail-block">
                        <h4>联动记录</h4>
                        <p>赔付记录：{ticketDetail?.compensations.length ?? 0} 条</p>
                        <p>库存事件：{ticketDetail?.inventoryEvents.length ?? 0} 条</p>
                        <ul className="reason-list compact-list">
                          {(ticketDetail?.compensations ?? []).map((item) => (
                            <li key={item.id}>
                              赔付方向：{item.direction}，金额：{item.amount}，状态：{item.status}
                            </li>
                          ))}
                          {(ticketDetail?.inventoryEvents ?? []).map((item) => (
                            <li key={item.id}>
                              库存动作：{item.eventType}，SKU：{item.skuCode}，数量：{item.quantity}
                            </li>
                          ))}
                          {(ticketDetail?.compensations.length ?? 0) === 0 &&
                          (ticketDetail?.inventoryEvents.length ?? 0) === 0 ? (
                            <li>当前还没有联动记录。</li>
                          ) : null}
                        </ul>
                      </div>

                      {selectedTicket.sourceKind === "quality_control" ? (
                        <div className="detail-block">
                          <h4>扫描记录</h4>
                          <ul className="reason-list compact-list">
                            {(ticketDetail?.scanRecords ?? []).map((item) => (
                              <li key={item.id}>
                                批次 {item.batchCode} · 结果 {item.result} · 实扫 {item.scannedQuantity}/{item.expectedQuantity}
                              </li>
                            ))}
                            {(ticketDetail?.scanRecords.length ?? 0) === 0 ? <li>暂无扫描记录。</li> : null}
                          </ul>
                        </div>
                      ) : null}

                      <div className="detail-block">
                        <h4>审批轨迹</h4>
                        <ul className="reason-list">
                          {(ticketDetail?.approvals ?? []).map((item) => (
                            <li key={item.id}>
                              {item.createdAt.slice(0, 19).replace("T", " ")} · {item.actorName} / {formatRole(item.actorRole)} · {item.action}
                            </li>
                          ))}
                        </ul>
                      </div>

                      <div className="detail-block">
                        <h4>全量时间线</h4>
                        <div className="timeline-list">
                          {timelineItems.map((item) => (
                            <div key={item.id} className="timeline-item">
                              <span className={`timeline-dot timeline-dot-${item.kind}`} />
                              <div className="timeline-body">
                                <div className="timeline-head">
                                  <strong>{item.title}</strong>
                                  <span>{formatTime(item.createdAt)}</span>
                                </div>
                                <p>{item.meta}</p>
                                <small>{item.note || "-"}</small>
                              </div>
                            </div>
                          ))}
                          {timelineItems.length === 0 ? <p className="muted-text">暂无时间线记录。</p> : null}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <p className="muted-text">请选择左侧工单查看详情。</p>
                  )}
                </aside>
              </div>
            ) : null}

            {activeSection === "logistics" ? (
              <section className="panel panel-form">
                <div className="panel-header">
                  <div>
                    <h2>新建物流异常</h2>
                    <p>保存前强制调用 V2 的重复校验与历史查询接口，确认运单真实存在。</p>
                  </div>
                </div>
                <div className="form-grid">
                  <label className="field">
                    <span>运单号</span>
                    <input value={logisticsForm.externalCode} onChange={(event) => setLogisticsForm({ ...logisticsForm, externalCode: event.target.value })} placeholder="PS2605290033" />
                  </label>
                  <label className="field">
                    <span>异常类型</span>
                    <select value={logisticsForm.exceptionType} onChange={(event) => setLogisticsForm({ ...logisticsForm, exceptionType: event.target.value })}>
                      <option value="lost">丢件</option>
                      <option value="damaged">破损</option>
                      <option value="rejected_by_customer">客户拒收</option>
                      <option value="delivery_timeout">超时未签收</option>
                      <option value="address_error">地址错误</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>赔付/损失金额</span>
                    <input value={logisticsForm.amount} onChange={(event) => setLogisticsForm({ ...logisticsForm, amount: event.target.value })} />
                  </label>
                  <label className="field field-full">
                    <span>异常描述</span>
                    <textarea value={logisticsForm.description} onChange={(event) => setLogisticsForm({ ...logisticsForm, description: event.target.value })} rows={6} placeholder="描述异常经过、客户反馈和证据情况" />
                  </label>
                </div>
                <div className="info-inline section-inline">
                  <strong>提交前校验</strong>
                  <p>提交时会先调用 V2 正式接口校验运单存在，不通过则不会生成工单。</p>
                </div>
                <div className="button-row">
                  <button className="primary-button" type="button" disabled={isLogisticsPending} onClick={() => void submitLogisticsTicket()}>
                    {isLogisticsPending ? "正在校验并创建..." : "创建物流异常工单"}
                  </button>
                </div>
              </section>
            ) : null}

            {activeSection === "qc" ? (
              <section className="panel panel-form">
                <div className="panel-header">
                  <div>
                    <h2>品控扫描</h2>
                    <p>扫描通过则直接放行；命中规则时创建或复用暂扣工单，并锁定批次。</p>
                  </div>
                </div>
                <div className="form-grid">
                  <label className="field">
                    <span>运单号</span>
                    <input value={qcForm.externalCode} onChange={(event) => setQcForm({ ...qcForm, externalCode: event.target.value })} placeholder="PS2605290033" />
                  </label>
                  <label className="field">
                    <span>批次号</span>
                    <input value={qcForm.batchCode} onChange={(event) => setQcForm({ ...qcForm, batchCode: event.target.value })} placeholder="BATCH-ABN-01" />
                  </label>
                  <label className="field">
                    <span>SKU</span>
                    <input value={qcForm.skuCode} onChange={(event) => setQcForm({ ...qcForm, skuCode: event.target.value })} />
                  </label>
                  <label className="field">
                    <span>应扫数量</span>
                    <input value={qcForm.expectedQuantity} onChange={(event) => setQcForm({ ...qcForm, expectedQuantity: event.target.value })} />
                  </label>
                  <label className="field">
                    <span>实扫数量</span>
                    <input value={qcForm.scannedQuantity} onChange={(event) => setQcForm({ ...qcForm, scannedQuantity: event.target.value })} />
                  </label>
                  <label className="field">
                    <span>破损等级</span>
                    <input value={qcForm.damageLevel} onChange={(event) => setQcForm({ ...qcForm, damageLevel: event.target.value })} />
                  </label>
                  <label className="field">
                    <span>操作人</span>
                    <input value={qcForm.operatorName} onChange={(event) => setQcForm({ ...qcForm, operatorName: event.target.value })} />
                  </label>
                  <label className="field">
                    <span>设备号</span>
                    <input value={qcForm.deviceCode} onChange={(event) => setQcForm({ ...qcForm, deviceCode: event.target.value })} />
                  </label>
                  <label className="check-field">
                    <input type="checkbox" checked={qcForm.specMatch} onChange={(event) => setQcForm({ ...qcForm, specMatch: event.target.checked })} />
                    <span>规格匹配</span>
                  </label>
                  <label className="check-field">
                    <input type="checkbox" checked={qcForm.labelMatch} onChange={(event) => setQcForm({ ...qcForm, labelMatch: event.target.checked })} />
                    <span>标签匹配</span>
                  </label>
                </div>
                <div className="info-inline section-inline">
                  <strong>扫描判定</strong>
                  <p>通过时只记扫描日志；命中规则时创建或复用同批次工单，并保持批次锁定直到工单关闭。</p>
                </div>
                <div className="button-row">
                  <button className="primary-button" type="button" disabled={isQcPending} onClick={() => void submitQc()}>
                    {isQcPending ? "正在判定规则..." : "提交扫描"}
                  </button>
                </div>
              </section>
            ) : null}

            {activeSection === "config" ? (
              <div className="workspace-content">
                <div className="workspace-main">
                  <section className="panel panel-form">
                    <div className="panel-header">
                      <div>
                        <h2>审批配置</h2>
                        <p>这里维护金额阈值、审批超时、重提次数和 V2 超时重试策略。</p>
                      </div>
                    </div>
                    {config ? (
                      <div className="form-grid">
                        {Object.entries(config).map(([key, value]) => (
                          <label key={key} className="field">
                            <span>{key}</span>
                            <input
                              value={String(value)}
                              onChange={(event) =>
                                setConfig({
                                  ...config,
                                  [key]: Number(event.target.value),
                                })
                              }
                            />
                          </label>
                        ))}
                      </div>
                    ) : null}
                    <div className="button-row">
                      <button className="primary-button" type="button" disabled={isConfigPending} onClick={() => void saveConfig()}>
                        保存审批配置
                      </button>
                    </div>
                  </section>
                </div>

                <aside className="status-dock">
                  <div className="status-dock-head">
                    <span>品控规则</span>
                    <strong>{qcRules.length} 条</strong>
                  </div>
                  <div className="status-dock-grid">
                    {qcRules.map((rule) => (
                      <div key={rule.id} className="stat-card status-card-compact">
                        <span>{rule.name}</span>
                        <strong>{rule.subtype}</strong>
                        <small>{rule.severity} · 暂扣 {rule.holdTimeoutMinutes} 分钟</small>
                      </div>
                    ))}
                  </div>
                </aside>
              </div>
            ) : null}

            {activeSection === "monitor" ? (
              <section className="panel">
                <div className="panel-header">
                  <div>
                    <h2>跨系统调用监控</h2>
                    <p>每次请求都生成 Request ID，并持久化调用时间、接口、状态码、耗时和错误信息。</p>
                  </div>
                </div>
                <div className="table-shell">
                  <table className="history-table">
                    <thead>
                      <tr>
                        <th>Request ID</th>
                        <th>接口</th>
                        <th>状态</th>
                        <th>耗时</th>
                        <th>时间</th>
                        <th>错误</th>
                      </tr>
                    </thead>
                    <tbody>
                      {monitorLogs.map((item) => (
                        <tr key={item.id}>
                          <td>{item.requestId}</td>
                          <td>{item.endpoint}</td>
                          <td>{item.responseStatus ?? "-"}</td>
                          <td>{item.durationMs} ms</td>
                          <td>{item.createdAt.slice(0, 19).replace("T", " ")}</td>
                          <td>{item.errorMessage || "-"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}
          </div>
        </main>
      </div>

      {pendingConfirmation ? (
        <div className="confirm-overlay" role="dialog" aria-modal="true" aria-label={pendingConfirmation.title}>
          <div className="confirm-card">
            <div className="confirm-head">
              <strong>{pendingConfirmation.title}</strong>
              <span>二次确认</span>
            </div>
            <p>{pendingConfirmation.description}</p>
            <div className="confirm-meta">
              <span>工单：{selectedTicket?.externalCode ?? "-"}</span>
              <span>版本：{selectedTicket?.version ?? "-"}</span>
              <span>操作人：{actorName}</span>
            </div>
            <div className="button-row">
              <button className="ghost-button" type="button" onClick={() => setPendingConfirmation(null)}>
                取消
              </button>
              <button
                className="primary-button"
                type="button"
                disabled={isActionPending}
                onClick={() => void submitAction(pendingConfirmation.action)}
              >
                {isActionPending ? "提交中..." : "确认继续"}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {toast ? <div className={`toast toast-${toast.kind}`}>{toast.message}</div> : null}
    </div>
  );
}
