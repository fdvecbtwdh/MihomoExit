# 出口 IP 选择（Exit IP Picker）

> 文档导航：[MihomoExit README](../README.md) › `docs/` › **出口 IP 选择** · 相关：[原型实测数据](exit-ip-research.md)

## 概述

MihomoExit 是 [Clash Party](https://github.com/mihomo-party-org/clash-party)（`smart_core` / v2.0.6，GPL-3.0）的个人分支。
本功能面向 `server` 为域名、且该域名会轮询到多个出口 IP 的节点：枚举出口 IP 池，按探测目标并行分类并校验实际出口，
把选中的出口 IP 固定进运行时配置的 `hosts`；扩展后支持多站点预设与通用规则（含 Cloudflare 拦截识别）、自定义预设、
快捷生成、全节点自动固定以及定时巡检与不可用时自动切换。

本仓库只包含 Windows 版；Android 端在独立仓库按同规格移植。

## 功能

侧边栏新增「出口 IP」页面（路由 `/exit-ip`）。

### 探测目标与规则

- **内置预设**（`src/shared/exitIp.ts`）：

  | 预设     | URL                                 | 说明                                                                                                                   |
  | -------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
  | E-Hentai | `https://e-hentai.org/`             | 默认。封禁/限流关键词 `temporarily banned` / `excessive request rate` / `excessive pageloads`；正常页关键词 `e-hentai` |
  | hanime1  | `https://hanime1.me/`               | 限流/封禁关键词为空；正常页关键词 `hanime1`                                                                            |
  | 通用     | `https://api.ipify.org?format=json` | 只看可接受状态码 + Cloudflare 拦截 + 可选关键词；URL 可改为任意地址                                                    |

  hanime1.me 实测（2026-12-27）：部分出口返回 HTTP 403、`cf-mitigated: challenge`、`<title>Just a moment...</title>`、
  正文含 `Attention Required`（且仍含 `hanime1` 字样），因此 `blocked` 必须在 `ok` 之前判定；正常页为 200 且含 `hanime1`。

- **判定顺序**：`banned` → `blocked` → `ok` → `failed`；网络异常单独分为 `timeout` / `failed`。
  - `banned`：正文命中 `bannedKeywords`（封禁页常为 HTTP 200）。
  - `blocked`：HTTP 403/429；Cloudflare 挑战检测命中；或正文命中 `blockedKeywords`。
  - `ok`：状态码可接受且满足正常关键词。可接受状态码默认为 200–399（可用 `okStatuses` 覆盖）；关闭 `followRedirects`
    且未显式接受 3xx 时，3xx 不算 `ok`；`okKeywords` 为空表示只看状态码。
- **Cloudflare 挑战/拦截检测**（`detectExitIpCloudflareChallenge`，默认开启）：
  - `cf-mitigated` 响应头包含 `challenge`；HTTP 503 且 `server: cloudflare`；
  - 正文（大小写不敏感）包含 `just a moment`、`attention required`、`checking your browser`、`verify you are human`、
    `cf-chl`、`challenge-platform`、`__cf_chl`。
  - **不**仅凭 `cf-ray` / `server: cloudflare` 判为拦截（正常 Cloudflare 站点也会带这些响应头）；`cf-ray` 只用于错误标签。
  - 关闭 `cfChallengeDetection` 后不再做上述头/状态/特征检测，但 403/429 与自定义 `blockedKeywords` 仍会判为 `blocked`。
- **自定义预设**：名称、URL、正常关键词（留空只看可接受状态码）、限流/封禁关键词、拦截关键词、可接受状态码
  （如 `200, 204`）、是否跟随重定向、是否开启 Cloudflare 检测。支持保存/编辑/删除，持久化在 `exit-ip-presets.json`
  （上限 50 条；文件缺失、损坏或条目非法时忽略，不影响内置预设）。
- **快捷生成预设**：输入 URL → 抓取一次响应 → 识别状态码、`<title>`、Cloudflare 拦截标记、候选关键词 → 预填到
  「新建自定义预设」表单。抓取优先使用主内核本地 mixed 端口（当前选中节点）；端口不可用或内核未运行时直连。
  HTML 页面候选关键词取域名二级标签 + 标题词（去停用词，最多 5 个）；JSON/纯文本接口不猜关键词（留空只看状态码）。
  页面被 Cloudflare 拦截时给出警告并预填拦截关键词；抓取失败返回明确错误。

### 单节点扫描与手动固定

- 节点下拉列出运行时配置里的所有节点（`server` 为域名的排在前面；`server` 是 IP 的节点提示没有出口池），
  默认选中主策略组当前选中的节点。
- 「扫描出口 IP」：枚举节点域名出口池 → 起临时 mihomo 内核 → 为每个候选 IP 克隆节点并开本地 mixed 监听端口 →
  并行探测所选目标 + `api.ipify.org` 出口校验。
- 结果表：出口 IP、出口校验（✓ 一致 / ✗ 实际 IP / ✗ 校验失败）、延迟、探测结果、操作（固定）。
- 「固定」把 `hosts` 合并进运行时配置生成阶段，再热重载主内核并恢复各 `Selector` 组原选中节点；失败回滚。手动固定来源为
  `manual`，自动扫描会跳过该域名、巡检不会检查/切换它。
- 固定状态：逐个固定项显示生效状态（见「生效校验」）、来源、目标、延迟、最近检查、最近切换、错误；支持单项取消与全部取消。
- 超时 3–30 秒（默认 8）、并发 1–16（默认 8）可调；单节点扫描可取消。

### 全节点自动固定

「扫描全部节点并自动固定」按当前运行时配置把所有 `server` 为域名的节点**按域名去重分组**（展示归属节点名），
依次枚举出口池、起临时内核探测全部候选，并展示每个域名的候选与判定；对每个域名自动固定**延迟最低且可用
（`ok` 且出口校验一致）** 的 IP。

- 手动固定的域名跳过（结果标为 `skipped` / 保留手动固定）。
- 无可用 IP、无 A 记录或探测失败时记录原因，不创建固定（已有自动固定保持不变；池内无可用时会更新该项状态与原因）。
- 本轮结果写入 `exit-ip-pins.json` 后只热重载主内核一次（失败回滚整份记录）。取消扫描时不应用本轮任何新 pin。
- 请求未带目标时默认使用通用目标；页面默认沿用当前选择的目标。

### 自动模式：定时巡检与自动切换

- 自动模式总开关默认关闭，开启后持久化在 `auto.enabled`；关闭后立即停止定时巡检，已有固定保留。
- 巡检间隔 1–60 分钟（默认 5，超范围钳制），持久化在 `auto.intervalMinutes`。
- 每轮巡检（定时触发或「立即巡检」；立即巡检要求自动模式已开启，且无扫描/巡检正在运行）：
  1. 只检查 `source === 'auto'` 的固定项（`manual` 跳过），使用该项保存的目标、超时与节点（找不到原节点时退回同域名的其他节点）。
  2. 探测当前固定 IP（目标分类 + 出口校验）。仍可用 → 更新 `lastCheck*`，保持固定。
  3. 不可用 → **复测一次**确认；复测恢复可用则保持固定。
  4. 复测仍不可用 → 按延迟探测 `candidates` 中除当前 IP 外的候选，选最低延迟可用 IP；
     仍没有 → 重新枚举该域名出口池并探测；仍没有 → 写入 `status: "no-usable"` 与原因，保留原 pin，下一轮再试。
  5. 找到可用替换 IP → 更新 pin 与切换元数据（`lastSwitchAt` / `lastSwitchFrom` / `lastSwitchReason` /
     `lastCheck*`），保存后热重载主内核（Selector 恢复、失败回滚）。
- 关键日志写入 `appLogger`，带 `[exitIp]` 前缀。

### UI 与 i18n

- 页面包含：探测目标与预设（预设下拉、自定义表单、快捷生成、保存/删除）、单节点扫描、自动固定与定时巡检（开关、
  间隔、保存间隔、扫描全部节点并自动固定、取消、立即巡检、上次/下次巡检、按域名结果与候选 chip）、固定状态面板。
- 文案覆盖 `zh-CN` / `en-US` / `zh-TW`。

## 数据文件

均位于应用数据目录（打包版 `%APPDATA%\MihomoExit\`，开发版 `%APPDATA%\mihomoexit-dev\`，便携版 `<exe>\data\`）。

### `exit-ip-pins.json`

```json
{
  "version": 2,
  "auto": { "enabled": false, "intervalMinutes": 5, "lastRunAt": 0, "lastResult": "" },
  "pins": { "<域名>": "<IPv4>" },
  "items": {
    "<域名>": {
      "source": "auto",
      "target": {
        "id": "generic",
        "name": "Generic",
        "url": "https://api.ipify.org?format=json",
        "bannedKeywords": [],
        "okKeywords": [],
        "blockedKeywords": [],
        "okStatuses": [200],
        "followRedirects": true,
        "cfChallengeDetection": true
      },
      "node": "<节点名>",
      "delayMs": 477,
      "timeoutSeconds": 8,
      "pinnedAt": 0,
      "lastCheckAt": 0,
      "lastCheckState": "ok",
      "lastCheckDetail": "...",
      "lastSwitchAt": 0,
      "lastSwitchFrom": "",
      "lastSwitchReason": "...",
      "lastError": "",
      "status": "ok",
      "candidates": ["..."]
    }
  }
}
```

- `pins` 是域名到固定 IP 的映射，`factory.ts` 只读取它合并进 `hosts`；`items` 为每项元数据（`source`: `auto` | `manual`，
  `status`: `ok` | `no-usable` | `error` | `""`，`candidates` 最多保存 64 个）；`auto` 为自动模式设置。
- **兼容**：旧格式 `{ "pins": { "<域名>": "<IPv4>" } }` 可直接读取，缺失的 `items` 补为 `{ source: "manual" }`，
  `auto` 用默认值；损坏 JSON、非对象或非法条目按空值/跳过处理。`auto.lastRunAt` / `auto.lastResult` 记录最近一轮巡检时间与摘要。

### `exit-ip-presets.json`

```json
{
  "version": 1,
  "presets": [
    {
      "id": "p-...",
      "name": "站点名",
      "url": "https://example.org/health",
      "bannedKeywords": [],
      "okKeywords": ["healthy"],
      "blockedKeywords": [],
      "okStatuses": [200],
      "followRedirects": true,
      "cfChallengeDetection": true,
      "createdAt": 0,
      "updatedAt": 0
    }
  ]
}
```

## 原理与实现

原型验证见 [exit-ip-research.md](exit-ip-research.md)；下面是当前实现的对应模块。

### 出口池发现（`src/main/exitIp/dns.ts`）

1. DoH `https://dns.alidns.com/resolve` 查询 `vip7.alidns.com` / `vip8.alidns.com` 的 A 记录，得到权威 NS 地址；
2. 用 `dgram` 向 NS 的 53 端口连续发 DNS A 查询（最多 80 次、约 10 秒；单个 NS 连续失败 3 次跳过；结果 ≥2 且连续
   30 次无新增后提前结束）收集 IP；
3. 结果不足 2 个时用 DoH 递归查询补充（最多 3 次）。

只支持 IPv4 A 记录；没有 A 记录（如只有 AAAA）的域名返回空池。

### 临时内核并行探测（`runner.ts` + `config.ts` + `probe.ts`）

- `buildExitIpProbeConfig` 克隆当前运行时配置，移除主内核字段（`mixed-port`、`port`、`external-controller*`、`listeners`、
  `secret`、`tun` 等，关闭 TUN、固定 `allow-lan: false`），为每个候选 IP 克隆一个节点（仅改 `name` 与 `server`，克隆名前缀
  自动避让已有节点名），并为每个克隆节点添加本地 mixed listener（随机空闲端口）。
- `runTempCoreProbes` 在临时目录链接 geo 数据、写入探测配置并启动 `mihomo`（与主内核同一份可执行文件），等待所有监听端口
  就绪后按并发数探测（`undici` `ProxyAgent` 经 `127.0.0.1:<port>` 请求）；结束、取消或异常时终止进程并清理临时目录。
- 每个候选：请求目标（读最多 32 KiB 正文，浏览器 UA，跟随重定向最多 3 次或按目标关闭），再请求
  `https://api.ipify.org?format=json` 校验实际出口是否等于候选 IP。
- 不切换主内核的节点选择。

### 响应分类（`probe.ts` + `shared/exitIp.ts`）

`classifyExitIpResponse(target, status, headers, body)` 顺序：

1. `banned`：命中 `bannedKeywords`（`detail` 尝试提取 `The ban expires in ...`）。
2. `blocked`：HTTP 403/429、`detectExitIpCloudflareChallenge` 命中、或命中 `blockedKeywords`；错误标签对 Cloudflare 相关
   场景记为 `Cloudflare challenge`，其余记为 `HTTP <code>`。
3. `ok`：状态码在 `okStatuses`（为空时 200–399；`followRedirects === false` 时默认排除 3xx）且满足 `okKeywords`
   （为空时不要求关键词）。
4. 其余为 `failed`。`classifyExitIpError` 将超时类异常记为 `timeout`，其它记为 `failed`。

`detectExitIpCloudflareChallenge`（`shared/exitIp.ts`）按顺序检查 `cf-mitigated` 含 `challenge`、503 + cloudflare、
正文命中 7 个挑战特征关键词（见「探测目标与规则」）。

### 自动选优与巡检决策（`shared/exitIpAuto.ts`）

纯函数，单测覆盖：

- `isExitIpResultUsable(result)`：`state === 'ok' && ok && egressOk`。
- `rankUsableExitIps` / `selectBestExitIp`：过滤可用项（要求有限延迟），按延迟升序、同延迟按 IP 排序，支持排除指定 IP。
- `decideExitIpPatrol({ pinnedIp, firstCheck, confirmCheck, cachedResults, refreshedResults })` 返回：
  - `keep`：固定 IP 仍可用，或复测恢复；
  - `confirm`：首次探测不可用，需要复测；
  - `switch`：复测失败后，在缓存候选或重扫结果中找到最低延迟可用 IP；
  - `rescan`：缓存候选未探测/无可用，需要继续探测候选或重新枚举出口池；
  - `no-usable`：重扫后仍无可用，保留原 pin 下轮重试。
- 服务层按 `firstCheck → confirmCheck → cachedResults → refreshedResults` 逐步调用同一函数。

### 固定写入、热重载与回滚（`pins.ts` + `service.ts` + `factory.ts`）

- `factory.ts` 的 `generateProfileUnlocked` 写出运行时配置前调用 `applyExitIpPinsToProfile`，把 `pins` 合并进 `hosts`
  （保留订阅/受控配置已有条目，同名以 pin 为准）。因此订阅更新、切换订阅、热重载、内核重启后固定都会重建。
- 固定、取消固定、自动扫描与巡检切换后调用 `mihomoHotReloadConfig()`：重载前快照所有 `Selector` 组的 `now`，重载后只恢复
  发生变化的组；失败时写回上一份 pin 记录并再次热重载（回滚），然后抛出错误。
- 手动固定：若 IP 变化则重置旧 IP 的 `lastCheck*` 并写入 `lastSwitchFrom/Reason = "manual pin"`；只改目标/延迟时也会更新元数据。
- 自动扫描固定：每项保存目标快照、代表节点、延迟、超时、候选池与 `lastCheck*`；`source = "auto"`。
- 巡检切换：更新 `pins` 与元数据（`lastCheckState` 保留旧 IP 的失败分类，`lastCheckDetail` 注明切换到新 IP），热重载后生效。

### 生效校验

与原型结论一致：控制器 `/dns/query` 不受 `hosts` 影响，不能用它判断固定是否生效。当前做法：当某个 `Selector` 组当前选中的
节点 `server` 等于固定域名时，经主内核 mixed 端口请求 `api.ipify.org`（10 秒缓存）与固定 IP 比对：一致 → 生效中；不一致或
请求失败 → 未生效；没有选中使用该域名的节点 → 未校验（`active: null`）。

### 定时调度

- 应用启动、内核启动完成后 `initExitIpAutoScheduler()` 读取 `auto` 设置并排下一轮 `setTimeout`（带 generation 计数避免
  异步读取竞态/重复定时器）；每轮巡检结束或跳过后重新排下一轮；关闭自动模式立即清掉定时器。
- 若到达巡检时间时有其它出口 IP 操作持锁（扫描/固定等），本轮跳过并重新排下一轮。

### 互斥、取消与日志

- 单节点扫描、全节点自动扫描、巡检、设置自动模式、手动固定/取消固定共用一把异步互斥锁（`withExitIpLock`）串行执行，
  IPC 立即返回快照，UI 通过轮询更新进度。
- 单节点扫描与全节点扫描各自持有临时内核句柄（`singleScanProc` / `autoScanProc`，巡检单独持有 `patrolScanProc`），
  取消某个任务只终止它自己的进程；被取消的自动扫描不保存任何新 pin，并清理本次结果上的自动固定标记。
- 进度状态在 `ExitIpSnapshot` 返回：`job`（单节点）、`autoJob`（全节点）、`pins`、`presets`、`auto`、`patrol`
  （`running` / `lastRunAt` / `lastResult` / `nextRunAt`）。

### 快捷生成抓取

`inspectExitIpTarget` 校验 http(s) URL 后：检查主内核 mixed 端口是否在监听（400ms TCP 探测），可用则经该端口请求，
否则直连；`inspectExitIpTargetUrl` 以浏览器 UA GET 一次（最多 3 次重定向、正文最多 64 KiB）→
`buildExitIpInspectResult` 提取状态、标题（解码 HTML 实体）、`server`、`cf-mitigated`、Cloudflare 拦截判定与关键词，
返回建议预设与诊断信息；网络错误返回 `error` 与带回退 URL 的建议。

## IPC 与代码结构

### IPC（main / preload / renderer 白名单一致）

| 通道                                      | 说明                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------ |
| `exitIpSnapshot`                          | 返回 `ExitIpSnapshot`（扫描任务、固定项视图、节点/策略组、预设、自动设置、巡检状态） |
| `exitIpScan` / `exitIpCancelScan`         | 启动/取消单节点扫描                                                                  |
| `exitIpPin` / `exitIpUnpin`               | 手动固定（`host`,`ip`,可选 `target`/`delayMs`）/ 取消一项或全部                      |
| `exitIpScanAll` / `exitIpCancelAutoScan`  | 启动/取消全节点自动扫描并固定                                                        |
| `exitIpSetAuto`                           | 设置自动模式开关与间隔（返回最新快照）                                               |
| `exitIpPatrolNow`                         | 立即巡检（需自动模式已开启）                                                         |
| `exitIpSavePreset` / `exitIpDeletePreset` | 保存/更新或删除自定义预设                                                            |
| `exitIpInspectTarget`                     | 快捷生成：抓取并识别一个 URL                                                         |

### 文件清单

新增：

- `src/shared/exitIp.ts`：类型、内置预设、CF 挑战检测、目标/预设归一化、钳制与存储目标解析。
- `src/shared/exitIpAuto.ts`：可用性判断、自动选优与巡检决策纯函数。
- `src/main/exitIp/config.ts`：域名/IP 校验、运行时配置节点/策略组提取、探测配置与 `hosts` 合并。
- `src/main/exitIp/dns.ts`：DNS 报文、DoH 与 UDP 出口池发现。
- `src/main/exitIp/probe.ts`：响应分类、经代理探测、出口校验、快捷生成抓取与识别。
- `src/main/exitIp/runner.ts`：临时内核启动/就绪等待/清理、并发探测、空闲端口。
- `src/main/exitIp/pins.ts`：`exit-ip-pins.json` 读写与旧格式兼容。
- `src/main/exitIp/presets.ts`：`exit-ip-presets.json` 解析、持久化、新增/更新。
- `src/main/exitIp/service.ts`：全部 IPC 服务逻辑（扫描、自动固定、巡检、固定、预设、快捷生成、调度、互斥与回滚）。
- `src/renderer/src/pages/exit-ip.tsx`：出口 IP 页面；`src/renderer/src/components/sider/exit-ip-card.tsx`：侧边栏卡片。
- 单测：`src/shared/{exitIp,exitIpAuto}.test.ts`、`src/main/exitIp/{config,dns,probe,pins,presets}.test.ts`。

修改：

- `src/main/core/factory.ts`（合并 `hosts`）、`src/main/index.ts`（启动后初始化巡检调度）。
- `src/main/utils/dirs.ts`（`exitIpPinsPath()`、`exitIpPresetsPath()`、开发数据目录隔离）。
- `src/main/utils/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/utils/ipc.ts`（IPC 与类型）。
- 侧边栏与路由注册：`src/shared/types.d.ts`、`src/shared/appConfig.ts`、`src/renderer/src/utils/sider.ts`、
  `src/renderer/src/components/sider/sider-cards.tsx`、`src/renderer/src/components/settings/sider-config.tsx`、
  `src/renderer/src/routes/{index,route-pages}.tsx`。
- 语言包 `src/renderer/src/locales/{zh-CN,en-US,zh-TW}.json`。
- fork 身份与发布：`electron-builder.yml`、`package.json`、`src/main/resolve/autoUpdater.ts`、`.github/workflows/build.yml`。
- 测试更新：`src/main/core/factory.test.ts`、`src/main/utils/dirs.test.ts`、`src/main/resolve/autoUpdater.test.ts`。

## 构建与测试

```powershell
pnpm install
pnpm dev              # 数据目录 %APPDATA%\mihomoexit-dev
pnpm run format:check
pnpm run lint:check
pnpm run typecheck
pnpm exec vitest run src/main/exitIp src/shared/exitIp.test.ts src/shared/exitIpAuto.test.ts
pnpm test
pnpm build:win --x64
```

- `exit-ip` 单测：7 个文件 72 个用例；相关测试（含 factory / dirs / autoUpdater / preload）11 个文件 94 个用例。
- 全量 `vitest run --retry=2`：1251 通过、1 跳过，仅 2 个与本分支无关的 Windows symlink 用例失败
  （`src/main/mcp/agents.test.ts`、`src/main/utils/app-info/linux.test.ts`）。
- 提交钩子与 CI 都会运行 `format:check`、`lint:check`、`typecheck`。`extra/sidecar`、`extra/files` 由
  `scripts/prepare.mjs` 生成，不要手改。

## 已知限制

- `hosts` 按域名生效，同一域名的多个节点共享一个固定；自动扫描按域名去重。
- 重载只快照恢复 `Selector` 组；`url-test` 等自动组在重载后可能重新测速并改变当前选中节点。
- 每次切换/固定/取消固定都会热重载一次主内核（短暂断连）；切换后热重载失败会回滚整份 `exit-ip-pins.json`（含元数据），
  日志与巡检结果会记录错误。
- 探测请求量：每个候选 IP 请求目标 1 次 + `api.ipify.org` 1 次；全节点自动扫描逐域名启动临时内核（36 个域名约 3 分钟、
  数百次 ipify 请求），真实站点只建议做小规模验证（E-Hentai / hanime1.me 等）。
- 出口池发现仅支持 IPv4 A 记录且依赖 alidns 权威 NS；无 A 记录或使用其他权威 DNS 的域名返回空池。CDN 类域名即使有 A
  记录，出口校验也不一致，会被标记为无可用 IP。
- 自动模式只在应用运行时生效；关闭后停止巡检但保留固定；手动固定优先于自动（自动扫描跳过、巡检不切换）。
- 无可用替换 IP 时保留原 pin 并标记 `no-usable`，下轮重试；不会删除 pin 或阻塞内核。
- 真实站点 hanime1 的正常 200 页面未在单节点扫描中命中（测试池的 2 个 IP 均返回 CF 403），该分支由单测覆盖；
  重扫后切换与热重载失败回滚路径由单测/代码覆盖，真实 E2E 主要覆盖缓存候选切换。
- 本仓库只包含 Windows 版（CI 只构建 Windows x64），macOS / Linux 未验证与打包；Android 端在独立仓库按同规格移植。
- 与原版 Clash Party 同时运行：原版以管理员身份运行时，非管理员启动的 MihomoExit 会触发上游的高权限内核提示/退出，
  上游的 Windows 管道清理也可能误杀高权限 mihomo；建议先退出原版。

## 验证摘要

- **2026-12-26（初次实现）**：单节点扫描 8 个出口 IP（1 可用 / 7 被限流，出口校验 8/8 一致）→ 固定 `85.211.240.74`，
  `hosts` 写入、实际出口与 Selector 恢复正确 → 取消固定恢复；自定义目标路径通过。
- **2026-12-28（多站点 / 自动模式）**：工具链 Node 24.18.0、pnpm 11.8.0、Electron 43.10.1（dev 生成物本地临时跳过
  高权限检查与管道清理，源码未改；已安装版与 `%APPDATA%\MihomoExit` 未改动；E2E 经 CDP 在渲染进程调 IPC）。
  - 检查：出口 IP 单测 72/72，相关 94/94；`format:check` / `lint:check` / `typecheck` 通过；全量 `vitest run --retry=2`
    1251 通过、仅 2 个已知 symlink 失败。
  - 预设 / 快捷生成：抓取 ipify → 200 / `server: cloudflare` / 未拦截 / 经 mixed 端口 / 无关键词建议；预设保存、更新、删除正常。
  - hanime1：1 次单节点扫描（默认节点池 2 个 IP）均判为 `blocked`（403、`Cloudflare challenge`、`Attention Required`、
    出口校验一致）；另 1 次手工 `curl` 验证原始响应。真实请求：hanime1 共 3 次（1 次手工 + 2 个候选），E-Hentai 0 次。
  - 全节点自动扫描（通用目标 ipify）：71 个节点 / 62 个 host 节点 / 36 个唯一域名 → 12 个自动固定最低延迟可用 IP
    （如 `jp… → 20.243.69.220`、`sg… → 4.193.248.65`），12 个池内无可用（`cos-cdn-*.alicdn.win`），12 个无 A 记录；
    `hosts` 写入 12 条，选中节点实际出口与 pin 一致。
  - 自动模式：间隔 999 钳制为 60、设为 1 后定时巡检触发（keep 12）；把固定 IP 改为不可用 `192.0.2.123` 后巡检复测确认并
    切换缓存候选（旧构建 jp → `20.222.233.16`，新构建 sg → `4.193.248.65`），`lastSwitchFrom` / `lastSwitchReason` 正确且热重载生效；
    重启后 `auto.enabled` / `intervalMinutes` / 12 条固定与切换元数据保持。
  - 手动：单节点扫描 `❇️射手座-A(通用)` 得 6 个可用候选，手动固定 `48.198.73.20`（`source: manual`、检查元数据重置）；巡检只检查
    11 条自动固定；取消后 `hosts` 条目移除、自动固定保留；关闭自动模式后 65 秒内未再巡检且固定保持。
  - UI：`#/exit-ip` 新控件与文案正常渲染、控制台 0 错误；测试结束清空 dev pin、删除测试预设文件，`exit-ip-pins.json`
    还原为 `{ "pins": {} }`。
- **当前发布**：`v2.0.6-build.3`（commit `c34c837`，workflow run `52145462486`）：资产
  `mihomoexit-windows-2.0.6-build.3-x64-setup.exe`（SHA-256 `924f65bc48b89eed8545932281ec740fe0b9c5992cccc8b1a8abbf8e0e72d114`）、
  `mihomoexit-windows-2.0.6-build.3-x64-portable.7z`（`383454bc34c135bbda58f6058417af7a47dc54e147dd185963b94d19c84c7ffb`）、
  对应 `.sha256`、`latest.yml`（`7055b358085d5023a1b020427bd96324a8fa8bcca31bd0f79c0d64e6e5173fd5`）与 `SHA256SUMS.txt`。
