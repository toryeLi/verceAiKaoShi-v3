# 运单全流程管理系统 V3

基于 `Next.js App Router + TypeScript` 实现的独立 `V3` 项目，覆盖：

- 物流异常人工上报
- 品控扫描与暂扣
- 一级 / 二级审批流
- 审批联动赔付与库存记录
- 调用 `V2` 真实接口的运单校验与快照同步
- 接口同步日志与监控面板

## 项目定位

`V3` 与 `V2` 是两个独立系统：

- `V2` 继续负责运单导入、解析、落库
- `V3` 负责异常工单、审批、品控扫描和联动执行
- `V3` 不直连 `V2` 数据库，只通过 `HTTP API` 访问 `V2`

当前 `V3` 已实际接入本仓库里的 `verceAiKaoShi`（V2）接口：

- `POST /api/v3/waybills/verify`
- `GET /api/v3/waybills/:externalCode`
- `GET /api/v3/waybills`
- `POST /api/orders/duplicates`
- `GET /api/history`

其中前 3 个是我刚补上的正式对外接口，后 2 个保留作为兼容回退。

## 环境变量

至少配置：

```bash
DATABASE_URL=
V2_BASE_URL=http://localhost:3000
```

可选：

```bash
V2_API_TOKEN=
POSTGRES_URL=
PRISMA_DATABASE_URL=
```

## 本地启动

1. 安装依赖

```bash
npm install
```

2. 启动开发环境

```bash
npm run dev
```

3. 构建验证

```bash
npm run build
```

## 主要能力

### 1. 物流异常上报

- 创建工单前实时调用 `V2` 校验运单是否存在
- 根据金额阈值和严重度自动进入一审或二审
- 驳回后支持有限次数重提

### 2. 品控扫描链路

- 扫描通过时只写扫描记录，不生成工单
- 命中规则时自动锁定批次并创建或复用品控工单
- 品控暂扣超时独立于审批超时，超时后自动升级到二审
- 品控主管可执行“误判快速放行”

### 3. 审批与联动

- 审批记录带 `actionKey`，避免重复点击重复落库
- 工单表包含 `version`，处理并发冲突
- 审批通过后在同一事务内写赔付记录、库存联动记录和批次解锁

### 4. 接口可观测性

- 每次跨系统调用生成独立 `Request ID`
- 持久化记录接口名、入参摘要、状态码、耗时和错误信息
- 前端监控面板可直接查看最近同步日志

## 目录说明

- `src/components/v3-workbench.tsx`
  前端工作台
- `src/lib/ticket-service.ts`
  工单状态机、审批动作、品控扫描和自动升级
- `src/lib/v2-client.ts`
  `V2` 接口客户端、重试、超时与日志
- `src/lib/db.ts`
  数据库初始化与默认规则种子
- `src/lib/repository.ts`
  查询、配置、看板和详情聚合
- `src/app/api/*`
  前后端联调接口
- `docs/V2-V3-接口文档.md`
  跨系统接口文档
- `docs/需求理解与假设说明.md`
  关键留白补全说明

## 交付文档

- [接口文档](./docs/V2-V3-%E6%8E%A5%E5%8F%A3%E6%96%87%E6%A1%A3.md)
- [需求理解与假设说明](./docs/%E9%9C%80%E6%B1%82%E7%90%86%E8%A7%A3%E4%B8%8E%E5%81%87%E8%AE%BE%E8%AF%B4%E6%98%8E.md)
# V3 异步导入链路

新增导入接口：`POST /api/import-tasks`（支持 multipart 的 `file`，或 JSON `{file_name,content}`），接口立即返回 `task_id`/`trace_id`。任务按 500 行批次写入 `import_tasks`、`import_task_batches` 和 `event_outbox`；调用 `PUT /api/import-tasks` 触发 worker（部署环境可由 cron/QStash 定时调用）。

进度：`GET /api/import-tasks/:id`；行级错误：`GET /api/import-tasks/:id/errors`；链路：`GET /api/traces/:traceId`；聚合监控：`GET /api/import-monitor/summary`。数据库使用现有 `DATABASE_URL`，迁移由 `ensureV3Tables()` 自动执行。JSON/CSV 内容可直接用于本地验证，缺少 `sku_code` 的行记录为 `E001`，任务最终状态为 `PARTIAL_SUCCESS`。
