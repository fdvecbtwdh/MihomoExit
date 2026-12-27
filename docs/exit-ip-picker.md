# 出口 IP 选择（Exit IP Picker）

> 文档导航：[MihomoExit README](../README.md) › `docs/` › **出口 IP 选择** · 相关：[前期验证与实测数据](exit-ip-research.md)

MihomoExit 在 [Clash Party](https://github.com/mihomo-party-org/clash-party)（mihomo-party-org/clash-party，v2.0.6，GPL-3.0）
基础上新增的功能：当节点 `server` 是域名、且该域名会轮询到多个出口 IP 时，枚举这个出口 IP 池，
并行探测每个出口 IP 的状态，并把挑中的出口 IP 固定下来（写入运行时配置的 `hosts`）。第二阶段加入了
多站点探测预设 / 通用规则（含 Cloudflare 拦截识别）、自定义预设与快捷生成，以及「自动扫描全部节点并固定 +
定时巡检 + 不可用时自动切换」。

## 功能

侧边栏新增「出口 IP」页面（路由 `/exit-ip`）：

### 1. 探测目标与规则

- **内置预设**：
  - `E-Hentai`（默认，保持原有行为）：`https://e-hentai.org/`，封禁/限流关键词
    `temporarily banned` / `excessive request rate` / `excessive pageloads`，正常页面关键词 `e-hentai`。
  - `hanime1.me`：`https://hanime1.me/`，限流/封禁关键词为空、正常页面关键词 `hanime1`。
    实测（2026-12-27，见下）该站对部分出口返回 Cloudflare 挑战页：HTTP 403、`cf-mitigated: challenge`、
    标题 `Just a moment...`、正文含 `Attention Required` 等特征；预设按通用规则判为 `blocked`，正常页（200 且含
    `hanime1`）判为 `ok`。
  - `通用（状态码 + CF 拦截）`：默认 URL `https://api.ipify.org?format=json`，可改成任意 URL；
    只看可接受状态码（默认 200–399）+ Cloudflare 拦截 + 可选关键词，不需要正常页面关键词。
- **通用 Cloudflare 挑战/拦截检测**（默认对所有目标开启，`cfChallengeDetection`）：
  - 依据：`cf-mitigated` 响应头包含 `challenge`；HTTP 503 且 `server: cloudflare`；正文（大小写不敏感）包含
    `just a moment`、`attention required`、`checking your browser`、`verify you are human`、`cf-chl`、
    `challenge-platform`、`__cf_chl`。
  - **不会**仅凭 `cf-ray` / `server: cloudflare` 判定为拦截（正常使用 Cloudflare 的站点也带这些头）。
  - 判定顺序：**`banned`（限流/封禁，优先于 ok）→ `blocked`（403/429、CF 挑战、自定义拦截关键词）→
    `ok`（可接受状态码且满足正常关键词）→ `failed`**；网络异常分为 `timeout` / `failed`。
- **自定义目标（预设）**：URL、预设名称、正常关键词（可留空：留空则只看可接受状态码）、限流/封禁关键词、
  拦截关键词、可接受状态码（如 `200, 204`；留空默认 2xx/3xx）、是否跟随重定向（关闭后 3xx 默认不算可用，
  除非显式写进可接受状态码）、Cloudflare 拦截检测开关。支持保存 / 编辑 / 删除多个命名预设，保存在应用数据目录
  `exit-ip-presets.json`（`{ "version": 1, "presets": [...] }`，上限 50 条；文件缺失、损坏或条目非法时按空/跳过处理，
  不影响内置预设）。
- **快捷生成预设**：输入一个 URL → 抓取一次响应（优先走主内核当前本地 mixed 端口，即当前选中节点；端口不可用时直连）→
  自动识别状态码、`<title>`、Cloudflare 标记 / 拦截原因、候选关键词 → 预填到可编辑表单（自动切到「新建自定义预设」），
  用户修改后保存为预设。JSON/纯文本接口不猜关键词（建议留空只看状态码）；被抓取页是 Cloudflare 拦截页时给出警告并
  预填拦截关键词；抓取失败（超时 / DNS / 连接错误）显示明确错误信息。

### 2. 单节点扫描与手动固定（原有能力）

- 选择节点：列出当前运行时配置里的所有节点（`server` 是域名的排在前面；`server` 直接是 IP 的节点没有出口池，会给出提示）。
  默认选中主策略组当前选中的节点。
- 扫描出口 IP：枚举所选节点域名的出口 IP 池 → 临时启动一个 mihomo 内核 → 为每个候选 IP 克隆节点并开一个
  本地 mixed 监听端口 → 并行探测每个候选 IP：
  - 所选探测目标（内置预设 / 自定义预设 / 通用规则）
  - `https://api.ipify.org?format=json` 校验实际出口 IP 是否等于候选 IP
- 结果表：出口 IP / 出口校验（✓ 出口 IP 一致 / ✗ 实际 IP / ✗ 校验失败）/ 延迟 / 探测结果（可用 · 被限流 · 被拦截 · 超时 · 不通）/ 操作（固定）。
- 手动固定：把 `hosts: { <节点域名>: <出口 IP> }` 写进**运行时配置生成阶段**，再热重载主内核并恢复各 Selector 组原先选中的节点。
  固定记录保存在应用数据目录的 `exit-ip-pins.json`，订阅更新、配置重载、内核重启后会自动重建。手动固定项来源标记为 `manual`；
  手动固定某域名后，自动模式不会再覆盖它（扫描全部节点时跳过、巡检不检查/不切换）。
- 固定状态：列出所有固定记录，展示生效状态（通过本地 mixed 端口实际请求 `api.ipify.org` 对比固定 IP；当前没有选中
  使用该域名的节点时显示「未校验」）、来源（自动 / 手动）、探测目标、延迟、最近检查时间与结果、最近切换时间/来源 IP/原因、
  错误或「无可用 IP」状态；可单独「取消固定」或「取消全部固定」（手动与自动固定都可以取消）。
- 超时（3–30 秒，默认 8）与并发数（1–16，默认 8）可调。

### 3. 自动扫描全部节点并自动固定

- 点击「扫描全部节点并自动固定」：按当前运行时配置把所有 `server` 为域名的节点**按域名去重分组**（同一域名的多个节点
  合并为一项并展示归属节点名）→ 依次枚举每个域名出口池、起临时内核并行探测全部候选 → 展示每个域名的候选与判定 →
  对每个域名自动选择**延迟最低且可用（`ok` + 出口校验一致）** 的 IP 并固定。
  - 手动固定过的域名会被跳过（结果里标注「保留手动固定」）。
  - 池里没有可用 IP（如 CDN 域名、出口校验不一致）或无法枚举（无 A 记录）时记录原因，不创建固定。
  - 本轮所有域名的 pin 与元数据写入 `exit-ip-pins.json` 后只热重载主内核一次（失败回滚整份记录）；
    扫描过程中可取消，取消时不应用本轮任何新 pin。
- 探测目标沿用页面当前选择（默认内置预设；CN 环境建议选「通用」并用 `api.ipify.org` 这类无害目标做大范围扫描）。

### 4. 定时巡检与自动切换

- **自动模式总开关**：默认关闭，开启后持久化（`exit-ip-pins.json` 的 `auto.enabled`）；关闭后停止定时巡检，已固定保持。
- **巡检间隔**：1–60 分钟，默认 5 分钟（超范围自动钳制），持久化在 `auto.intervalMinutes`。
- 每一轮巡检（定时触发或手动「立即巡检」按钮；手动巡检要求自动模式已开启）：
  1. 只检查来源为 `auto` 的固定项（`manual` 跳过）；使用该固定项当初扫描/切换时保存的探测目标与超时、节点。
  2. 用临时内核探测当前固定 IP：目标站点分类 + `api.ipify.org` 出口校验。
  3. 仍可用（`ok` + 出口校验一致）→ 更新最近检查时间/结果，跳过。
  4. 不可用 → **先复测一次**确认（避免瞬断误判）；复测通过则视为恢复、保持固定。
  5. 复测仍不可用 → 依次尝试：
     - 逐个探测当初保存的候选池（排除当前固定 IP），选最低延迟可用 IP；
     - 仍没有 → 重新枚举该域名出口池并探测，选最低延迟可用 IP；
     - 仍没有 → 标记 `status: no-usable`、写入原因，**保留原 pin 不删除**，下一轮再试。
  6. 找到可用替换 IP → 更新 pin 与元数据（`lastSwitchAt` / `lastSwitchFrom` / `lastSwitchReason` /
     `lastCheckAt` / `lastCheckState` / `lastCheckDetail`），保存记录后热重载主内核（Selector 快照恢复、失败回滚），
     出口实际生效。
- 单节点扫描、全节点自动扫描、巡检、手动固定/取消固定共用**同一把异步互斥锁**串行执行，不阻塞 UI/事件循环；
  取消某个任务的扫描只终止它自己的临时内核。
- 关键步骤写入 `appLogger`（带 `[exitIp]` 前缀），包括开始/完成、取消、复测确认、切换原因、无可用 IP、回滚等，便于排查。

### 5. UI / i18n

- 页面保留节点下拉与单节点扫描；新增「探测目标与预设」（预设下拉、自定义表单、快捷生成、保存/删除预设）、
  「自动固定与定时巡检」（自动开关、巡检间隔、保存间隔、扫描全部节点并自动固定、取消、立即巡检、上次/下次巡检状态、
  按域名结果与候选判定）、扩展后的固定状态面板（自动/手动标记与检查/切换状态）。
- 新文案补齐 `zh-CN` / `en-US` / `zh-TW`；IPC（main / preload / renderer）新增
  `exitIpScanAll` / `exitIpCancelAutoScan` / `exitIpSetAuto` / `exitIpPatrolNow` / `exitIpSavePreset` /
  `exitIpDeletePreset` / `exitIpInspectTarget`。

上游原有功能（订阅、策略组、规则、TUN、覆写、Sub-Store 等）没有改动。

## 数据文件

- `exit-ip-pins.json`（应用数据目录）：
  ```json
  {
    "version": 2,
    "auto": { "enabled": false, "intervalMinutes": 5, "lastRunAt": 0, "lastResult": "" },
    "pins": { "<域名>": "<IP>" },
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
  **向后兼容**：旧格式 `{ "pins": { "<域名>": "<IP>" } }` 仍可正常读取（`items` 补为 `source: "manual"`，
  `auto` 用默认值）；损坏 JSON / 非对象 / 非法条目按空值或跳过处理并回退。`factory.ts` 仍只读取 `pins` 映射合并进 `hosts`。
- `exit-ip-presets.json`：`{ "version": 1, "presets": [{ id, name, url, bannedKeywords, okKeywords, blockedKeywords, okStatuses, followRedirects, cfChallengeDetection, createdAt, updatedAt }] }`。

## 原理

与原型 `Ehentai-Node-Checker`（`egress.py` / `parallel_runner.py` / `ehentai_probe.py`，见 `docs/exit-ip-research.md`）一致：

1. **出口池发现**（`src/main/exitIp/dns.ts`）
   - DoH `https://dns.alidns.com/resolve?name=vip7.alidns.com&type=A`、`vip8` 拿权威 NS 的 IP；
   - 用 `dgram` 直接向 NS 的 53 端口连续发 DNS A 查询（最多 80 次 / 约 10 秒，单个 NS 连续失败 3 次跳过）收集 A 记录；
   - 结果不足 2 个时再用 DoH 递归查询补充（最多 3 次）。仅支持 IPv4 A 记录；没有 A 记录的域名（例如纯 IPv6 节点）会返回空池。
2. **临时核心并行探测**（`src/main/exitIp/runner.ts` + `config.ts` + `probe.ts`）
   - 复制当前运行时配置，删掉主内核字段（端口、外部控制器、listeners、secret、tun 等），
     为每个候选 IP 克隆节点（只改 `name` 和 `server`，名字用 `__exit_ip_<i>` 避免冲突），
     每个克隆节点配一条 `listeners`（`type: mixed`、`listen: 127.0.0.1`、随机空闲端口、`proxy: 克隆名`）；
   - 在临时目录（链接 `work` 目录里的 geo 数据）起 `mihomo`（`extra/sidecar`，与主内核同一份可执行文件），
     等所有监听端口就绪后并发探测（`undici` 的 `ProxyAgent` 经 `127.0.0.1:<port>` 请求目标站点与 ipify）；
   - 结束/取消/异常时终止临时内核并删除临时目录；不切换主内核的节点选择。
3. **判定**（`src/main/exitIp/probe.ts` 的 `classifyExitIpResponse` / `classifyExitIpError` 与
   `src/shared/exitIp.ts` 的 `detectExitIpCloudflareChallenge`）
   - `banned` 最先（封禁页也是 HTTP 200）；然后 `blocked`（403/429、`cf-mitigated: challenge`、503+cloudflare、
     CF 挑战页特征、自定义拦截关键词）；再 `ok`（可接受状态码 + 正常关键词；不跟随重定向时 3xx 默认不算 ok）；
     其余 `failed`；超时类异常记 `timeout`。
4. **自动选优 / 巡检决策**（`src/shared/exitIpAuto.ts`，纯函数，单测覆盖）
   - `isExitIpResultUsable`：`state === 'ok' && ok && egressOk`；
   - `selectBestExitIp` / `rankUsableExitIps`：过滤可用项，按延迟升序（同延迟按 IP）排序；
   - `decideExitIpPatrol`：`keep` / `confirm`（复测确认）/ `switch`（最低延迟可用候选）/ `rescan`（缓存候选
     不可用或缺失，需重枚举出口池）/ `no-usable`（仍无可用）。服务层按此决策链驱动探测与热重载。
5. **固定**（`src/main/exitIp/pins.ts` + `src/main/core/factory.ts`）
   - `exit-ip-pins.json` 位于应用数据目录（打包版 `%APPDATA%\MihomoExit\exit-ip-pins.json`，
     开发版 `%APPDATA%\mihomoexit-dev\exit-ip-pins.json`）；
   - `factory.ts` 的 `generateProfileUnlocked` 在写出运行时配置（`work/config.yaml`）前调用
     `applyExitIpPinsToProfile`，把 `pins` 合并进 `hosts`（保留订阅/受控配置里已有的 `hosts`，同名条目 pin 优先）；
   - 因为每次生成运行时配置都会合并，订阅更新、切换订阅、热重载、内核重启后固定都会自动重建；
   - 固定/取消固定/自动切换后调用 `mihomoHotReloadConfig()` 热重载主内核；重载前快照所有 `Selector` 组的 `now`，重载后只恢复发生变化的组；
     重载失败会回滚整份 pin 记录（含元数据）并返回错误。
6. **生效状态**（`src/main/exitIp/service.ts`）
   - 与原型结论一致：控制器 `/dns/query` 不受 `hosts` 影响，不能用它判断固定是否生效；
     这里改为：只有当某个 Selector 组当前选中的节点 `server` 正好是该固定域名时，才经主内核的 mixed 端口请求
     `api.ipify.org`（10 秒缓存）与固定 IP 比对：一致 → 生效中；不一致/请求失败 → 未生效；没有选中使用该域名的节点 → 未校验。
7. **定时调度**（`src/main/exitIp/service.ts`）
   - 应用启动、内核启动完成后 `initExitIpAutoScheduler()` 按 `auto.enabled/intervalMinutes` 设置 `setTimeout`（带 generation 防竞态）；
   - 每轮巡检结束（或取消/跳过）后重新排下一轮；关闭自动模式立即清掉定时器。

## 代码改动

新增：

- `src/shared/exitIp.ts`：主进程与渲染进程共用的类型、内置预设（E-Hentai / hanime1.me / 通用）、通用 CF 挑战检测、
  目标/预设归一化、超时/并发/巡检间隔钳制、存储目标反序列化。
- `src/shared/exitIpAuto.ts`：自动选优（延迟排序、跳过不可用/出口校验失败）与巡检决策纯函数。
- `src/main/exitIp/config.ts`：域名/IP 校验、从运行时配置提取节点和策略组、生成临时探测配置、合并 `hosts`。
- `src/main/exitIp/dns.ts`：DNS 报文构造/解析、DoH、UDP 轮询发现出口池。
- `src/main/exitIp/probe.ts`：经本地 mixed 端口探测目标站点并分类、ipify 出口校验、快捷生成预设的抓取与识别。
- `src/main/exitIp/runner.ts`：空闲端口分配、临时 mihomo 内核启动/就绪等待/清理、并发探测。
- `src/main/exitIp/pins.ts`：`exit-ip-pins.json` 读写（v2 元数据 + 旧格式兼容/迁移）与合并进运行时配置。
- `src/main/exitIp/presets.ts`：自定义预设 `exit-ip-presets.json` 解析/持久化/新增更新。
- `src/main/exitIp/service.ts`：快照、单节点扫描、全节点自动扫描并固定、定时巡检与自动切换、自定义预设、
  快捷生成、固定/取消固定（互斥锁、临时内核句柄隔离、Selector 快照恢复、失败回滚、appLogger 日志）。
- `src/renderer/src/pages/exit-ip.tsx`：出口 IP 页面（扩展）。
- `src/renderer/src/components/sider/exit-ip-card.tsx`：侧边栏卡片。
- 单测：`src/shared/exitIp.test.ts`、`src/shared/exitIpAuto.test.ts`、
  `src/main/exitIp/{config,dns,probe,pins,presets}.test.ts`。

修改：

- `src/main/core/factory.ts`：生成运行时配置时合并出口 IP 固定的 `hosts`。
- `src/main/utils/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/utils/ipc.ts`：新增 IPC
  `exitIpSnapshot` / `exitIpScan` / `exitIpCancelScan` / `exitIpPin` / `exitIpUnpin` /
  `exitIpScanAll` / `exitIpCancelAutoScan` / `exitIpSetAuto` / `exitIpPatrolNow` /
  `exitIpSavePreset` / `exitIpDeletePreset` / `exitIpInspectTarget`。
- `src/main/utils/dirs.ts`：`exitIpPinsPath()`、`exitIpPresetsPath()`；未打包运行的数据目录为 `%APPDATA%\mihomoexit-dev`。
- `src/main/index.ts`：内核启动后调用 `initExitIpAutoScheduler()`。
- 侧边栏接入：`src/shared/types.d.ts`、`src/shared/appConfig.ts`、`src/renderer/src/utils/sider.ts`、
  `src/renderer/src/components/sider/sider-cards.tsx`、`src/renderer/src/components/settings/sider-config.tsx`、
  `src/renderer/src/routes/{index,route-pages}.tsx`。
- 语言包：`zh-CN` / `en-US` / `zh-TW` 增加 `exitIp.*` 与 `sider.cards.exitIp`。
- fork 身份：`electron-builder.yml`、`package.json`、`src/main/resolve/autoUpdater.ts`。
- 测试更新：`src/main/core/factory.test.ts`、`src/main/utils/dirs.test.ts`、`src/main/resolve/autoUpdater.test.ts`。

## 构建与运行（Windows）

```powershell
# 依赖（Node 24 + pnpm 11.8.0；prepare 会从 GitHub 下载 mihomo sidecar、geo 数据等）
pnpm install

# 开发运行（数据目录 %APPDATA%\mihomoexit-dev，与正式版 Clash Party 隔离）
pnpm dev

# 检查（与上游 git 钩子一致）
pnpm run format:check
pnpm run lint:check
pnpm run typecheck
pnpm test

# 打包安装包 / 免安装版
pnpm build:win
```

> 注意：未打包开发运行时 `configureAppPaths()` 会强制把数据目录设为 `%APPDATA%\mihomoexit-dev`；
> 打包后的 MihomoExit 使用 `%APPDATA%\MihomoExit`。两者都不会读写 `%APPDATA%\mihomo-party`（Clash Party 正式版）。

使用：把订阅导入 MihomoExit（或把现有 profile YAML 复制到自己的数据目录），打开侧边栏「出口 IP」→
选择探测目标（或输入 URL 快捷生成预设并保存）→ 扫描单个节点后点「固定」，或直接点「扫描全部节点并自动固定」→
打开「自动模式」并按需调整巡检间隔；面板显示「生效中」/「自动」/「手动」/最近检查与切换原因即表示生效。

## 已知限制 / 注意事项

- `hosts` 按节点域名生效：固定了某域名后，所有使用该域名的节点都会解析到固定 IP；若订阅里多个节点共用同一域名，固定对它们同时生效
  （自动扫描按域名去重，同一域名的多个节点共享一个固定）。
- 固定/取消固定/自动切换后主内核会热重载一次（短暂断开现有连接）；只快照恢复 `Selector` 组，`url-test` 等自动组在重载后
  可能重新测速并改变当前选中节点。
- 如果订阅/受控配置本身写了同名 `hosts` 条目，固定期间以 pin 为准；取消固定后恢复原条目。
- 扫描时临时核心与主内核共用同一份 mihomo 可执行文件；每个候选 IP 会对目标站点请求 1 次 + `api.ipify.org` 1 次。
  自动扫描 36 个域名时会启动 36 次临时内核并发出数百次 ipify 请求，不要频繁执行；真实站点（E-Hentai / hanime1.me 等）
  只建议小规模扫描。
- 出口池发现只查 IPv4 A 记录；没有 A 记录或使用其他权威 DNS 的域名可能返回空池（当前 E2E 中 36 个域名里有 12 个
  「DNS queries returned nothing」、12 个 CDN 域名池里无可用出口）。后续可按需扩展 AAAA / 通用 DoH。
- 自动模式只有在应用运行时生效；关闭自动模式会立即停止定时巡检，但不会删除已有固定。
- 手动固定优先于自动：手动固定的域名不会被「扫描全部节点」覆盖，也不会被巡检切换；取消手动固定后需重新扫描（或自动扫描）才会恢复自动固定。
- 切换后若主内核热重载失败，会回滚整份 pin 记录并在日志/巡检结果中标记错误；原 pin 不会丢。
- 自动更新源已指向 fork 仓库（`fdvecbtwdh/MihomoExit`），由 `.github/workflows/build.yml` 的自动构建发布
  `v<version>` Release；还没发过 Release 时「检查更新」会失败（不会把上游版本装回来）。
- 上游更新同步：`git fetch upstream && git rebase upstream/smart_core`（fork 的改动集中在 `src/main/exitIp/`、`src/shared/exitIp*.ts`、
  页面与侧边栏注册，以及 `factory.ts` 的一处合并调用，冲突面较小）。
- 许可证：上游 Clash Party 为 GPL-3.0，本 fork 同样以 GPL-3.0 发布，保留原 `LICENSE` 与版权声明。
- 分发/提交时不要包含任何订阅 URL、token、`%APPDATA%` 里的配置或 `exit-ip-pins.json` / `exit-ip-presets.json`。
- Android（第二阶段计划）：fork `MetaCubeX/ClashMetaForAndroid`（Kotlin + Go/mihomo 内核），把 `dns.ts` / `probe.ts` /
  `exitIpAuto.ts` 的算法移植到 Kotlin/Go，通过覆写/生成配置写入 `hosts` 实现固定，UI 在 Android 客户端新增同样页面。
  本轮只做 Windows 版；Android 移植在下一轮按同规格进行。
- 与原版 Clash Party 共存：原版以管理员身份运行时，其 `mihomo.exe` 是高权限进程；上游的启动前检查（`ensureNoHighPrivilegeCore`）
  会让非管理员启动的 MihomoExit 弹出「检测到高权限内核」并退出/要求以管理员重启，上游的 Windows 管道清理（`cleanupWindowsNamedPipes`）
  也会把路径读不到的高权限 mihomo 当作自己的旧内核去结束。作为替代客户端单独安装使用时没有这个问题；同时运行两个客户端时
  建议先退出原版（或同样以管理员运行，但会触发上面的清理逻辑）。二期可把这两处改为只认本应用安装路径下的内核。

## 验证记录

### 2026-12-26（Windows 本机，单节点扫描 + 手动固定）

工具链：Node v24.18.0、pnpm 11.8.0（`npm i -g pnpm@11.8.0`）、Electron 43.10.1、JDK 25；
`extra/sidecar` 与 `extra/files` 由 `scripts/prepare.mjs` 下载。

| 检查               | 命令                                                                                                                                                                                      | 结果                                                                                                                                    |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 新模块单测         | `pnpm exec vitest run src/main/exitIp src/shared/exitIp.test.ts`                                                                                                                          | 5 个文件 31 个用例全过                                                                                                                  |
| 相关单测           | `pnpm exec vitest run src/main/exitIp src/shared/exitIp.test.ts src/main/core/factory.test.ts src/main/utils/dirs.test.ts src/main/resolve/autoUpdater.test.ts src/preload/index.test.ts` | 9 个文件 53 个用例全过                                                                                                                  |
| 格式 / lint / 类型 | `pnpm run format:check`、`pnpm run lint:check`、`pnpm run typecheck`                                                                                                                      | 全部通过（退出码 0）                                                                                                                    |
| 渲染层与主进程构建 | `pnpm exec electron-vite build`                                                                                                                                                           | 通过（`out/main`、`out/preload`、`out/renderer` 生成）                                                                                  |
| 全量单测           | `pnpm exec vitest run`                                                                                                                                                                    | 只有 2 个与本改动无关的 Windows 符号链接权限用例失败（`src/main/mcp/agents.test.ts`、`src/main/utils/app-info/linux.test.ts`，`EPERM`） |

端到端：`pnpm exec electron-vite build` 后用 `node_modules/electron/dist/electron.exe . --remote-debugging-port=9333`
（数据目录 `%APPDATA%\mihomoexit-dev`，本地测试构建临时跳过高权限内核检查与管道清理，源码未改）验证了单节点扫描 8 个出口 IP、
固定/取消固定、hosts 写入与实际出口一致、Selector 恢复、自定义目标等（详见上一版记录）。

### 2026-12-28（Windows 本机，多站点预设 + 自动固定 + 定时巡检/自动切换）

工具链与隔离：Node v24.18.0、pnpm 11.8.0、Electron 43.10.1；dev 数据目录 `%APPDATA%\mihomoexit-dev`（沿用现成测试 profile，
71 个节点 / 62 个 host 节点 / 36 个唯一域名）；真实 mihomo 内核（端口 17890–17892）。运行中的已安装版 MihomoExit 与
`%APPDATA%\MihomoExit` 未修改；dev 构建仅在生成物 `out/main/index.js` 本地临时跳过 `checkHighPrivilegeCore` 与
`cleanupWindowsNamedPipes`（源码未改），避免干扰已安装实例。E2E 通过 CDP（`http://127.0.0.1:9333/json`）在渲染进程调用
`window.electron.ipcRenderer.invoke(...)`，脚本放在系统临时目录，不在仓库内。

单测 / 静态检查（命令原文与退出码）：

| 检查               | 命令                                                                                                                                                                                                                    | 结果                                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 新增/相关单测      | `pnpm exec vitest run src/main/exitIp src/shared/exitIp.test.ts src/shared/exitIpAuto.test.ts src/main/core/factory.test.ts src/preload/index.test.ts src/main/utils/dirs.test.ts src/main/resolve/autoUpdater.test.ts` | 11 个文件 94 个用例全过（退出码 0）                                                                                |
| 出口 IP 单测       | `pnpm exec vitest run src/main/exitIp src/shared/exitIp.test.ts src/shared/exitIpAuto.test.ts`                                                                                                                          | 7 个文件 72 个用例全过（退出码 0）                                                                                 |
| 格式 / lint / 类型 | `pnpm run format:check && pnpm run lint:check && pnpm run typecheck`                                                                                                                                                    | 全部通过（退出码 0）                                                                                               |
| 全量单测           | `pnpm exec vitest run --retry=2`                                                                                                                                                                                        | 1251 通过 / 1 跳过，仅 2 个与本次无关的 Windows symlink 用例（`mcp/agents.test.ts`、`app-info/linux.test.ts`）失败 |
| 构建               | `pnpm exec electron-vite build`                                                                                                                                                                                         | 通过（退出码 0）                                                                                                   |

真实 E2E 结果：

1. **预设 / 自定义 / 快捷生成**：
   - 快捷生成 `https://api.ipify.org?format=json`（走主内核 mixed 端口 17890）：`status=200`、`server=cloudflare`、
     `blocked=false`、`via=proxy`、`keywords=[]`、建议 `name=ipify`、`okKeywords=[]`（JSON 接口不猜关键词）。
   - 保存自定义预设 `ipify JSON` → 更新为 `ipify JSON v2`（`okKeywords:["ip"]`、`okStatuses:[200]`、`followRedirects:false`）
     → 删除；`exit-ip-presets.json` 增删与持久化正常。
2. **hanime1 预设 + Cloudflare 拦截分类（真实站点小规模验证）**：
   - 单节点扫描默认节点 `🇯🇵日本-S(通用)`（域名池 2 个 IP：`20.189.206.153` / `20.89.242.127`，1 次单节点扫描，每个 IP 1 次 hanime1 请求 + 1 次 ipify）：
     两个候选均 `state=blocked`、`status=403`、`error="Cloudflare challenge"`、
     `detail="Cloudflare challenge page (attention required) ..."`、`egressOk=true`（其余字段见下）。
   - 另做 1 次手工 `curl`（经已安装版 mixed 端口 7890）确认原始响应：HTTP 403、`Cf-Mitigated: challenge`、`Server: cloudflare`、
     `<title>Just a moment...</title>`、正文含 `challenge-platform` / `__cf_chl` / `hanime1`；因此判定顺序必须是 blocked 在 ok 之前
     （正文含 `hanime1` 也不会误判为正常页）。
   - 真实请求计数：hanime1 共 3 次（1 次手工 curl + 单节点扫描 2 个候选各 1 次）；**E-Hentai 0 次**。
   - hanime1 正常页（200 且含 `hanime1`）与 CF 挑战页（200/403/`cf-mitigated`/`Just a moment`/`Attention Required`/
     `Checking your browser`/`Verify you are human`/`cf-chl`/`challenge-platform`/`__cf_chl`）分类由单测覆盖；
     未对 hanime1 寻找正常出口做额外请求。
3. **扫描全部节点并自动固定（通用目标 `https://api.ipify.org?format=json`，`okStatuses:[200]`，超时 8s，并发 8）**：
   - 36 个唯一域名全部处理（耗时约 3 分钟）：12 个域名自动固定（`bestIp` 为池内最低延迟且 `ok` + 出口校验一致的 IP），
     12 个域名池里无可用出口（`cos-cdn-*.alicdn.win` 10 个候选全部不可用/出口校验失败），12 个域名 DNS 未返回 A 记录。
   - 12 个自动固定：`hkv6a…→172.197.162.53 (477ms)`、`hkv6b…→70.153.27.27 (560ms)`、`usa…→104.42.148.21 (672ms)`、
     `usc…→104.42.148.21 (744ms)`、`hk…→13.75.77.136 (911ms)`、`jp…→20.243.69.220 (297ms)`、`jpa…→20.89.242.127 (516ms)`、
     `sg…→4.193.248.65 (538ms)`、`kr…→20.194.4.73 (438ms)`、`hkv6c…→172.197.162.62 (544ms)`、`ida…→70.153.27.27 (645ms)`、
     `twa…→70.157.26.204 (513ms)`。
   - `exit-ip-pins.json` 写入 v2 结构（`pins` + 每项 `source:auto`、`target` 快照、`node`、`delayMs`、`lastCheck*`、`candidates`）；
     `work/config.yaml` 的 `hosts` 同步出现 12 条；页面固定状态显示 12 条「自动」，选中节点对应域名显示「生效中」且实际出口一致
     （如 `sg…` 实际出口 `4.193.248.65`、`jp…` 实际出口 `20.243.69.220`）。
4. **自动模式 / 定时巡检 / 自动切换**：
   - `exitIpSetAuto({enabled:true, intervalMinutes:999})` → 钳制为 60；`exitIpSetAuto({enabled:true, intervalMinutes:1})` → 1，
     `nextRunAt` 为 60 秒后；写入 `auto.enabled/intervalMinutes`。
   - 手动「立即巡检」：`checked 12 auto pin(s): keep 12, switched 0, no usable 0, errors 0`
     （每项 `lastCheckState=ok`、`lastCheckDetail="ok · HTTP 200 · … ms · egress …"`）。
   - 自动切换（旧构建，定时器触发）：把 `jp…` 固定项改成不可用 `192.0.2.123` 后等待下一次定时巡检：
     `checked 12 auto pin(s): keep 11, switched 1, no usable 0, errors 0`，`jp…` 从 `192.0.2.123` 切换到 `20.222.233.16`，
     `lastSwitchFrom=192.0.2.123`、`lastSwitchReason="pinned IP 192.0.2.123 is failed; switching to cached candidate"`，
     日志可见先探测失败、复测确认、再探测缓存候选并热重载。
   - 自动切换（新构建，含修复后）：把 `sg…`（当时选中节点对应域名）改成 `192.0.2.123` 后触发巡检：
     切换到 `4.193.248.65`，`lastCheckState=failed`、`lastCheckDetail="failed · … → switched to 4.193.248.65 (verified ok)"`；
     另在新构建启动后等待定时器再次触发一轮巡检：`lastRunAt` 更新、`keep 12`，证明定时器/防竞态逻辑正常。
   - 重启持久化：通过 IPC `quitApp` 退出并重新启动 dev 应用后，`auto.enabled=true`、`intervalMinutes=1`、12 条固定项与
     `lastSwitch*` 元数据全部保留；日志显示 `Auto patrol scheduler started (every 1 min)`。
5. **手动固定 / 取消固定 / 与自动模式互不覆盖**：
   - 单节点扫描 `❇️射手座-A(通用)`（`hkv6a…` 域名，通用目标）得 6 个可用候选；选 `48.198.73.20 (468ms)` 手动固定：
     `source=manual`、`lastCheckAt=0`、`lastCheckDetail="manual pin"`、`lastSwitchFrom=172.197.162.53`、`lastSwitchReason="manual pin"`。
   - 立即巡检：`checked 11 auto pin(s)`（跳过手动固定的域名），手动项保持 `lastCheckAt=0` / `manual pin` 不被覆盖。
   - 取消固定：该域名 pin 与 `work/config.yaml` 的 `hosts` 条目移除，剩余 11 条自动固定保持；实际出口
     `20.222.233.16`（jp pin）验证 hosts 生效。
   - 关闭自动模式（`exitIpSetAuto({enabled:false, intervalMinutes:5})`）：`nextRunAt=0`，等待 65 秒后 `lastRunAt` 未变、
     11 条固定保持。
6. **UI 渲染**：CDP 打开 `#/exit-ip`，页面出现「出口 IP 选择」「探测目标与预设」「通用（状态码 + CF 拦截）」「输入 URL 快捷生成预设」
   「抓取并识别」「单节点扫描」「自动固定与定时巡检」「扫描全部节点并自动固定」「立即巡检」「固定状态」「自动」等文本，
   2 个下拉、6 个开关、按钮齐全；控制台 0 个错误；截图确认布局正常。
7. **清理**：通过「取消全部固定」清空 pin（hosts 恢复仅剩原 `dns.alidns.com` / `doh.pub`），退出 dev 应用；把
   `%APPDATA%\mihomoexit-dev\exit-ip-pins.json` 还原为 `{ "pins": {} }`、删除测试生成的 `exit-ip-presets.json`；
   已安装版 MihomoExit 与 `%APPDATA%\MihomoExit` 未被改动。
