export type UserRole = "reporter" | "level1_approver" | "level2_approver" | "qc_manager";

export type TicketSourceKind = "logistics" | "quality_control";

export type LogisticsExceptionType =
  | "lost"
  | "damaged"
  | "rejected_by_customer"
  | "delivery_timeout"
  | "address_error";

export type QualityExceptionSubtype =
  | "quantity_mismatch"
  | "appearance_damage"
  | "spec_mismatch"
  | "label_error"
  | "batch_abnormal";

export type ExceptionType = LogisticsExceptionType | QualityExceptionSubtype;

export type TicketStatus =
  | "pending_level1"
  | "pending_level2"
  | "rejected"
  | "executing"
  | "completed"
  | "fast_released"
  | "timed_out_closed";

export type HoldStatus = "none" | "locked" | "escalated" | "fast_released" | "resolved";

export type ResolutionType =
  | "compensate_customer"
  | "reship"
  | "return_to_inventory"
  | "release_goods"
  | "return_supplier"
  | "repurchase"
  | "downgrade_sale"
  | "manual_followup";

export type SeverityLevel = "low" | "medium" | "high" | "critical";

export type SyncSource = "realtime_v2" | "local_snapshot";

export type V2WaybillSnapshot = {
  externalCode: string;
  senderStore: string;
  senderName: string;
  senderPhone: string;
  senderAddress: string;
  receiverStore: string;
  receiverName: string;
  receiverPhone: string;
  receiverAddress: string;
  amount: number;
  waybillStatus: string;
  sourceUpdatedAt?: string;
  skuCode: string;
  skuName: string;
  skuQuantity: number;
  skuSpec: string;
  note: string;
  syncedAt?: string;
  submittedAt?: string;
  createdAt?: string;
};

export type V3Ticket = {
  id: string;
  externalCode: string;
  sourceKind: TicketSourceKind;
  exceptionType: ExceptionType;
  exceptionSubtype: string;
  severity: SeverityLevel;
  status: TicketStatus;
  holdStatus: HoldStatus;
  reporterName: string;
  reporterRole: UserRole;
  currentApproverRole: UserRole | null;
  amount: number;
  description: string;
  decision: string;
  resolutionType: ResolutionType | null;
  resubmitCount: number;
  maxResubmitCount: number;
  version: number;
  sourceRequestId: string;
  relatedScanKey: string | null;
  snapshotSyncMode: SyncSource;
  snapshotSyncedAt: string | null;
  slaDueAt: string | null;
  holdDueAt: string | null;
  executedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ApprovalRecord = {
  id: string;
  ticketId: string;
  actionKey: string;
  actorName: string;
  actorRole: UserRole;
  action: string;
  stage: string;
  comment: string;
  expectedVersion: number;
  nextVersion: number;
  resolutionType: ResolutionType | null;
  createdAt: string;
};

export type CompensationRecord = {
  id: string;
  ticketId: string;
  approvalRecordId: string;
  direction: "customer_compensation" | "supplier_recovery";
  amount: number;
  status: "pending" | "recorded";
  note: string;
  createdAt: string;
};

export type InventoryEvent = {
  id: string;
  ticketId: string;
  approvalRecordId: string;
  eventType: "restock" | "reship" | "supplier_return" | "repurchase" | "release";
  quantity: number;
  skuCode: string;
  batchCode: string;
  note: string;
  createdAt: string;
};

export type ScanRecord = {
  id: string;
  batchCode: string;
  externalCode: string;
  skuCode: string;
  expectedQuantity: number;
  scannedQuantity: number;
  damageLevel: number;
  specMatch: boolean;
  labelMatch: boolean;
  operatorName: string;
  deviceCode: string;
  result: "passed" | "exception";
  exceptionSubtype: string;
  holdStatus: HoldStatus;
  ticketId: string | null;
  ruleHits: Array<{ ruleId: string; reason: string }>;
  createdAt: string;
};

export type SyncLog = {
  id: string;
  requestId: string;
  endpoint: string;
  requestSummary: string | Record<string, unknown>;
  responseStatus: number | null;
  durationMs: number;
  success: boolean;
  errorMessage: string;
  createdAt: string;
};

export type QcRule = {
  id: string;
  name: string;
  subtype: QualityExceptionSubtype;
  severity: SeverityLevel;
  autoCreateTicket: boolean;
  directToLevel2: boolean;
  quantityDiffThreshold: number;
  damageLevelThreshold: number;
  requireSpecMatch: boolean;
  requireLabelMatch: boolean;
  holdTimeoutMinutes: number;
  enabled: boolean;
  updatedAt: string;
};

export type WorkflowConfig = {
  approvalAmountThresholdLevel2: number;
  level1TimeoutMinutes: number;
  level2TimeoutMinutes: number;
  maxResubmitCount: number;
  qcDefaultHoldTimeoutMinutes: number;
  v2SyncPageSize: number;
  v2RequestTimeoutMs: number;
  v2RetryTimes: number;
};

export type DashboardPayload = {
  stats: {
    totalTickets: number;
    pendingLevel1: number;
    pendingLevel2: number;
    completedTickets: number;
    lockedBatches: number;
    syncSuccessRate: number;
  };
  recentTickets: V3Ticket[];
  recentSyncLogs: SyncLog[];
};

export type TicketDetailPayload = {
  ticket: V3Ticket;
  snapshot: V2WaybillSnapshot | null;
  snapshotSource: SyncSource;
  approvals: ApprovalRecord[];
  compensations: CompensationRecord[];
  inventoryEvents: InventoryEvent[];
  scanRecords: ScanRecord[];
};
