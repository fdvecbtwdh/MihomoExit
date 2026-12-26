# 出口 IP 选择：前期验证与实测数据

来源：`C:\Users\gusiy\orca\projects\Ehentai-Node-Checker`（已实测通过的原型工具，规格见其中 `SPEC.md`、`README.md`）。

## 1. 现象

- 订阅里很多节点（tuic 为例）的 uuid / password / port / sni 完全相同，**只有 `server` 域名不同**。
- 节点 `server` 域名由权威 DNS（alidns：`vip7.alidns.com` / `vip8.alidns.com`）**轮询**返回一个出口 IP 池里的某一个 IP。
- 实测池子大小（每个节点域名 60–80 次直接查权威 DNS，或 500 次验证饱和）：
  - `🇺🇸美国-A(通用)`、`🇺🇸美国-C(通用)`：同一组 7 个 IP
  - `🇯🇵日本-A(通用)`：7 个；`🇯🇵日本-S(通用)`：8 个；`🇭🇰香港-A(通用)`：8 个；`🇸🇬新加坡-A(通用)`：8 个；`❇️射手座-A(通用)`：9 个
  - `🇺🇸美国-V(通用)`、`🇺🇸美国-X(通用)`：`server` 直接是 IP（固定出口，无池）
- 池里每个 IP 是独立出口服务器，出口 IP 就是它自己（经 ipify 校验一致）。
- E-Hentai 按**出口 IP** 封禁：响应 HTTP 200，正文 240 字节：
  `This IP address has been temporarily banned due to an excessive request rate. ... The ban expires in X hours and Y minutes`
- 同一节点名，不同 core 进程/会话可能落到池里不同 IP（DNS 轮询 + 会话粘性）；主 Clash 的节点会话是持久的（切走再切回同一出口 IP）。

## 2. 让主 Clash 固定走某个出口 IP 的办法（已实测）

### 2.1 `hosts` 映射 + 重载配置

在配置顶层 `hosts` 里加一条 `<节点 server 域名>: <固定 IP>`，然后 `PUT /configs?force=true`（body `{"path": "<绝对路径>"}`）重载主核心配置。

- 之后该节点域名解析即用该 IP（mihomo 实测生效）。
- 注意：重载后代理组选择会重置，要快照所有 `Selector` 组的 `now`（`GET /proxies`）并在重载后 `PUT /proxies/{group} {"name": now}` 恢复。
- 注意：`GET /dns/query?name=...&type=A` 不受 `hosts` 影响（实测 mihomo v1.19.35），不能用它判断固定是否生效；用经代理端口请求 `https://api.ipify.org?format=json` 校验实际出口 IP。
- 局限：Clash Party 自己重载配置/更新订阅/重启后会失效。**在自研客户端里，配置由自己生成，可在生成配置时直接写入 `hosts`，更新订阅后自动重建——这是 fork 客户端路线的优势。**

### 2.2 节点变体（备选）

克隆节点（只改 `name` + `server=IP`）作为独立节点，直接选它；可多个 IP 并存。

## 3. 出口池枚举（已实测，1 秒级）

1. DoH `https://dns.alidns.com/resolve?name=vip7.alidns.com&type=A`（vip7/vip8）拿权威 NS 的 IP 列表；
2. 用 Python 标准库构造 DNS A 查询报文，UDP 直发 NS 的 53 端口，连发 60–80 次（~1s）收集所有 A 记录 → 即池子；
3. 不足时用 DoH 递归查询补充。

参考实现：`Ehentai-Node-Checker\egress.py`（`build_dns_query` / `parse_dns_response` / `discover_pool` / `_udp_collect`）。

## 4. 并行出口探测（已实测）

- 起一个**临时 mihomo 核心**（用主配置副本 + 去端口/TUN/外部控制器 + 加 `listeners`）；每个候选 IP 克隆一个节点（`ehn-ip-<i>`，`server=IP`）并配一个 `listeners` 项（`type: mixed`, `listen: 127.0.0.1`, `port: <空闲端口>`, `proxy: ehn-ip-<i>`）。
- 线程池并行经各自端口探测：`https://e-hentai.org/`（分类见下）+ `https://api.ipify.org?format=json`（校验实际出口 IP == 候选 IP）。
- mihomo `listeners` 的 `proxy` 支持节点名/组名；实测 7 个 IP 并行 5.2 秒出结果。
- 参考实现：`Ehentai-Node-Checker\egress.py`（`build_egress_config` / `probe_egress_candidate` / `scan_egress`）+ `parallel_runner.py`。

### 判定分类（e-hentai 探针）

- `banned`：HTTP 200 且正文含 `temporarily banned` / `excessive request rate` / `excessive pageloads`（必须在 ok 之前判断）；detail 可提取 `The ban expires in …`
- `blocked`：403 / 429、`cf-mitigated: challenge`、503+cloudflare、或正文含 `just a moment` / `attention required` / `cf-chl` / `challenge-platform`
- `ok`：HTTP 200–399 且正文含 `e-hentai`
- `timeout` / `failed`：异常分类
- 参考：`Ehentai-Node-Checker\ehentai_probe.py`

## 5. 主核心流水线探测节点（已实测，可选）

把一个分组的所有节点测一遍而不换掉当前节点的方法：mihomo 在客户端发起 `CONNECT` 那一刻按当前分组选中的节点选路，连接建立后切换选中节点不影响在途连接。所以：
切节点（控制器 `PUT /proxies/{group}`，~16ms）→ 等 0.08s → 后台线程发探测 → 立刻切下一个（并发上限 8）；全部发起后立即恢复原节点。33–34 个节点 13 秒左右，33 节点 11 ok / 22 banned。
参考：`Ehentai-Node-Checker\service.py`（`_serial_flow`）。

## 6. Clash Party 的接口（原型用到的）

- MCP：`http://127.0.0.1:28765/mcp`，Bearer token 在 `%APPDATA%\mihomo-party\config.yaml`（`mcpToken`/`mcpPort`）；工具：`get_state`、`list_proxy_groups`、`list_group_members`、`list_rules`、`select_proxy` 等。
- 控制器：Windows 命名管道 `\\.\pipe\MihomoParty\mihomo-admin-<user>-<pid>`（`os.listdir('\\\\.\\pipe')` 找名字含 mihomo 的），或 HTTP 控制器 `127.0.0.1:9090`。支持 `/version`、`/configs`、`/proxies`、`/rules`、`/dns/query`、`PUT /configs?force=true`、`PUT /proxies/{group}`。
- 参考：`clash_controller.py`、`clash_mcp.py`。
