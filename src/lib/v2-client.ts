import { getWorkflowConfig, saveSnapshot, saveSyncLog } from "@/lib/repository";
import type { V2WaybillSnapshot } from "@/types/v3";

type V2HistoryResponse = {
  items: Array<{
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
    submittedAt?: string;
    createdAt?: string;
  }>;
  total: number;
  message?: string;
};

type V2FormalWaybill = {
  recordId: string;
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
  submittedAt?: string;
  createdAt?: string;
};

type V2FormalWaybillListResponse = {
  requestId: string;
  items: V2FormalWaybill[];
  total: number;
  page: number;
  pageSize: number;
  message?: string;
};

type V2FormalWaybillDetailResponse = {
  requestId: string;
  item?: V2FormalWaybill;
  message?: string;
};

type V2FormalWaybillVerifyResponse = {
  requestId: string;
  items: Array<{
    externalCode: string;
    exists: boolean;
  }>;
  message?: string;
};

function getV2BaseUrl() {
  const baseUrl =
    process.env.V2_BASE_URL ||
    process.env.V2_URL ||
    process.env.NEXT_PUBLIC_V2_BASE_URL;

  if (!baseUrl?.trim()) {
    throw new Error("未配置 V2_BASE_URL，无法调用 verceAiKaoShi（V2）接口。");
  }

  return baseUrl.trim().replace(/\/$/, "");
}

function getV2Headers() {
  const token = process.env.V2_API_TOKEN?.trim();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit, timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(input, { ...init, signal: controller.signal, cache: "no-store" });
  } finally {
    clearTimeout(timer);
  }
}

function parseJsonBody<T>(rawBody: string) {
  if (!rawBody.trim()) {
    return {} as T & { message?: string };
  }

  try {
    return JSON.parse(rawBody) as T & { message?: string };
  } catch {
    throw new Error("V2 接口返回了非 JSON 响应。");
  }
}

function shouldRetryCall(responseStatus: number | null, error: unknown) {
  if (responseStatus !== null) {
    return responseStatus === 429 || responseStatus >= 500;
  }

  if (!(error instanceof Error)) {
    return true;
  }

  if (error.name === "AbortError") {
    return true;
  }

  if (error.message.includes("未配置 V2_BASE_URL")) {
    return false;
  }

  return !error.message.includes("非 JSON 响应");
}

async function callV2<T>(endpoint: string, init: RequestInit, requestSummary: Record<string, unknown>) {
  const config = await getWorkflowConfig();
  const baseUrl = getV2BaseUrl();
  const requestId = `v3-${crypto.randomUUID()}`;
  let lastError = "";
  let responseStatus: number | null = null;
  const startedAt = Date.now();

  for (let attempt = 0; attempt <= config.v2RetryTimes; attempt += 1) {
    try {
      responseStatus = null;

      const headers = new Headers(init.headers);
      headers.set("Content-Type", "application/json");
      headers.set("X-Request-Id", requestId);
      const tokenHeaders = getV2Headers();
      if (tokenHeaders.Authorization) {
        headers.set("Authorization", tokenHeaders.Authorization);
      }

      const response = await fetchWithTimeout(
        `${baseUrl}${endpoint}`,
        {
          ...init,
          headers,
        },
        config.v2RequestTimeoutMs,
      );

      responseStatus = response.status;
      const data = parseJsonBody<T>(await response.text());

      if (!response.ok) {
        lastError = data.message ?? `V2 接口返回 ${response.status}`;
        if ((response.status === 429 || response.status >= 500) && attempt < config.v2RetryTimes) {
          continue;
        }
        throw new Error(lastError);
      }

      void saveSyncLog({
        requestId,
        endpoint,
        requestSummary,
        responseStatus,
        durationMs: Date.now() - startedAt,
        success: true,
        errorMessage: "",
      }).catch((error) => {
        console.error("saveSyncLog failed", error);
      });

      return { data, requestId };
    } catch (error) {
      lastError = error instanceof Error ? error.message : "V2 接口调用失败";
      if (attempt < config.v2RetryTimes && shouldRetryCall(responseStatus, error)) {
        continue;
      }
    }
  }

  void saveSyncLog({
    requestId,
    endpoint,
    requestSummary,
    responseStatus,
    durationMs: Date.now() - startedAt,
    success: false,
    errorMessage: lastError,
  }).catch((error) => {
    console.error("saveSyncLog failed", error);
  });

  throw new Error(lastError || "V2 接口调用失败");
}

function normalizeSnapshot(item: V2HistoryResponse["items"][number]): V2WaybillSnapshot {
  const sourceUpdatedAt = item.sourceUpdatedAt ?? item.submittedAt;

  return {
    externalCode: item.externalCode,
    senderStore: item.senderStore ?? "",
    senderName: item.senderName ?? "",
    senderPhone: item.senderPhone ?? "",
    senderAddress: item.senderAddress ?? "",
    receiverStore: item.receiverStore ?? "",
    receiverName: item.receiverName ?? "",
    receiverPhone: item.receiverPhone ?? "",
    receiverAddress: item.receiverAddress ?? "",
    amount: Number(item.amount ?? 0),
    waybillStatus: item.waybillStatus ?? "imported",
    sourceUpdatedAt,
    skuCode: item.skuCode ?? "",
    skuName: item.skuName ?? "",
    skuQuantity: Number(item.skuQuantity ?? 0),
    skuSpec: item.skuSpec ?? "",
    note: item.note ?? "",
    submittedAt: sourceUpdatedAt ?? item.submittedAt,
    createdAt: item.createdAt,
  };
}

function normalizeFormalSnapshot(item: V2FormalWaybill): V2WaybillSnapshot {
  const sourceUpdatedAt = item.sourceUpdatedAt ?? item.submittedAt;

  return {
    externalCode: item.externalCode,
    senderStore: item.senderStore ?? "",
    senderName: item.senderName ?? "",
    senderPhone: item.senderPhone ?? "",
    senderAddress: item.senderAddress ?? "",
    receiverStore: item.receiverStore ?? "",
    receiverName: item.receiverName ?? "",
    receiverPhone: item.receiverPhone ?? "",
    receiverAddress: item.receiverAddress ?? "",
    amount: Number(item.amount ?? 0),
    waybillStatus: item.waybillStatus ?? "imported",
    sourceUpdatedAt,
    skuCode: item.skuCode ?? "",
    skuName: item.skuName ?? "",
    skuQuantity: Number(item.skuQuantity ?? 0),
    skuSpec: item.skuSpec ?? "",
    note: item.note ?? "",
    submittedAt: sourceUpdatedAt ?? item.submittedAt,
    createdAt: item.createdAt,
  };
}

async function tryCallV2<T>(
  endpoint: string,
  init: RequestInit,
  requestSummary: Record<string, unknown>,
) {
  try {
    return await callV2<T>(endpoint, init, requestSummary);
  } catch {
    return null;
  }
}

export async function verifyWaybillInV2(externalCode: string) {
  const formalResult = await tryCallV2<V2FormalWaybillVerifyResponse>(
    "/api/v3/waybills/verify",
    {
      method: "POST",
      body: JSON.stringify({ codes: [externalCode] }),
    },
    { type: "verify_waybill_formal", externalCode },
  );

  if (formalResult) {
    return {
      exists: Array.isArray(formalResult.data.items)
        ? formalResult.data.items.some((item) => item.externalCode === externalCode && item.exists)
        : false,
      requestId: formalResult.requestId,
    };
  }

  const { data, requestId } = await callV2<{ duplicates: string[] }>(
    "/api/orders/duplicates",
    {
      method: "POST",
      body: JSON.stringify({ codes: [externalCode] }),
    },
    { type: "verify_waybill", externalCode },
  );

  return {
    exists: Array.isArray(data.duplicates) && data.duplicates.includes(externalCode),
    requestId,
  };
}

export async function getWaybillSnapshotFromV2(externalCode: string, options?: { persist?: boolean }) {
  const shouldPersist = options?.persist ?? true;
  const formalResult = await tryCallV2<V2FormalWaybillDetailResponse>(
    `/api/v3/waybills/${encodeURIComponent(externalCode)}`,
    { method: "GET" },
    { type: "waybill_detail_formal", externalCode },
  );

  if (formalResult?.data.item) {
    const snapshot = normalizeFormalSnapshot(formalResult.data.item);
    if (shouldPersist) {
      await saveSnapshot(snapshot);
    }
    return {
      snapshot,
      requestId: formalResult.requestId,
    };
  }

  const verifyResult = await verifyWaybillInV2(externalCode);
  if (!verifyResult.exists) {
    return {
      snapshot: null,
      requestId: verifyResult.requestId,
    };
  }

  const { data, requestId } = await callV2<V2HistoryResponse>(
    `/api/history?q=${encodeURIComponent(externalCode)}&page=1&pageSize=50`,
    { method: "GET" },
    { type: "history_lookup", externalCode },
  );

  const exact = (data.items ?? []).find((item) => item.externalCode === externalCode);
  const snapshot = exact ? normalizeSnapshot(exact) : null;

  if (snapshot && shouldPersist) {
    await saveSnapshot(snapshot);
  }

  return {
    snapshot,
    requestId,
  };
}

export async function listWaybillsFromV2(page = 1, pageSize = 50) {
  const formalResult = await tryCallV2<V2FormalWaybillListResponse>(
    `/api/v3/waybills?page=${page}&pageSize=${pageSize}`,
    { method: "GET" },
    { type: "waybill_list_formal", page, pageSize },
  );

  if (formalResult) {
    const items = (formalResult.data.items ?? []).map(normalizeFormalSnapshot);
    if (items.length > 0) {
      await Promise.all(items.map((snapshot) => saveSnapshot(snapshot)));
    }

    return {
      items,
      total: Number(formalResult.data.total ?? items.length),
      requestId: formalResult.requestId,
    };
  }

  const { data, requestId } = await callV2<V2HistoryResponse>(
    `/api/history?page=${page}&pageSize=${pageSize}`,
    { method: "GET" },
    { type: "history_page", page, pageSize },
  );

  const items = (data.items ?? []).map(normalizeSnapshot);
  if (items.length > 0) {
    await Promise.all(items.map((snapshot) => saveSnapshot(snapshot)));
  }

  return {
    items,
    total: Number(data.total ?? items.length),
    requestId,
  };
}
