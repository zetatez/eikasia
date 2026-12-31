# eikasia — Web 客户端设计

> 状态：已实现（2026-12-26）
> 定位：`eikasiad` 的浏览器全功能 owner 客户端，支持本机、LAN 与公网反向代理访问。
> 权威协议仍以 `crates/eikasia-core/src/protocol.rs` 和 `docs/http-api.md` 为准；本文件定义
> Web 专属的认证、静态资源、布局与前端行为。

## 1. 目标与非目标

**目标**

- `eikasiad` 直接提供浏览器访问：本机 `http://127.0.0.1:7421`、LAN、以及 HTTPS 反向代理。
- 一份构建产物 `web/dist` 即可部署；**不嵌入** 到 `eikasiad` 二进制，由配置显式指定目录。
- 一次交付完整 owner 客户端能力（覆盖 TUI/daemon 的会话、审批、工作区与诊断面板），
  而不是只做聊天 MVP。
- 认证只为 Web 配置独立密码，不依赖 `server.token`，也不回退到它。
- Web 登录后就是 **owner**，不叠加 Web 专属权限限制（不限制目录、不限制 RPC 子集，
  `full` 模式默认允许）。
- 布局严格对齐 TUI 的 pane 布局系统与 workspace 持久化语义，而不是另造一套
  Workbench/Focus/Tabs/Split 预设。
- UI 现代、干净、mobile-first；桌面与移动端都可用。

**非目标**

- 不替换现有 `/share/<id>` 单 session 访客功能；它继续是独立的 guest 流程。
- 不新增 WebSocket 或第二套后端协议；复用现有 `/rpc`、`/api/v1`、`/events` 与
  `clients/ts`。
- 不做多人实时协作、账号体系或 OAuth。
- 不在本期实现持久 PTY 终端（见 §9.6 的限制与后续方案）。

## 2. 已确认的决策

| 主题 | 决策 |
| --- | --- |
| 前端技术栈 | React + TypeScript + Vite，产物在 `web/dist` |
| 静态资源 | `eikasiad` 从 `[server] web_dir` 读取并服务；不 `include_dir!` 嵌入二进制 |
| Web 密码 | `[server] web_password`，独立配置；`server.token` 不作为 Web 密码，也不作为回退 |
| Web 权限 | 登录即 owner：等价 `TokenScope::Full` + owner origin；无 Web 专属 guard |
| Web 布局 | 完整复用 TUI 的 10 种 `PaneLayout`、`[layout] enabled` 顺序与 workspace 持久化 |
| 认证方式 | 密码登录 + HttpOnly cookie session；Web UI 不提供 pairing-code 流程 |
| 传输 | 沿用 HTTP `/rpc`、`/api/v1`、`/events`(SSE)；浏览器带 cookie 访问 |
| 多布局 | 即 TUI 的 `StackUp` / `Fibonacci` / `FibonacciDiagonal` / `Grid` / `Rows` / `StackDown` / `Hacker` / `Tabby` / `Columns`；默认顺序首项 `stack-up` |

## 3. 总体架构

```
┌──────────────────────── browser (web/dist, React + TS + Vite) ────────────────────────┐
│  workspace pane 布局（与 TUI 10 种 layout 一致）                                        │
│  session rail / transcript / composer / approvals / diff / terminal / pickers ...      │
│  cookie session + EventSource /events + JSON-RPC /rpc                                  │
└───────────────────────────────▲──────────────────────────────────────────┬─────────────┘
                                │ SSE notifications                        │ POST /rpc
┌───────────────────────────────┴──────────────────────────────────────────▼─────────────┐
│ eikasiad HTTP listener (crates/eikasiad/src/http.rs)                                            │
│  /health /openapi.json /pair(无 cookie)   /web/*(登录/配置/上传)  静态 web_dir          │
│  /rpc /api/v1 /events /stats /api/v1/blob/*   —— bearer 或 web cookie 都可用           │
│  /share/<id> —— 独立访客流程，保持不变                                                 │
└─────────────────────────────────────────────────────────────────────────────────────────┘
                                │
                   现有 Daemon dispatch / Store / BlobStore / config
```

- 浏览器与 TUI 共用同一个 daemon、同一份事件日志和同一条 RPC dispatch。
- 静态资源只是前端壳；所有数据一律走认证后的 HTTP API。
- 反向代理只需转发到 `[server] http` 监听地址，无需为 Web 另开端口。

## 4. 配置与部署

### 4.1 新增配置

```toml
[server]
http = "127.0.0.1:7421"
token = "{env:EIKASIA_REMOTE_TOKEN}"      # 现有字段，仍是 HTTP/TCP API 的 bearer 凭据
web_password = "{file:~/.config/eikasia/web-password}"  # 新增：Web 登录密码（独立）
web_dir = "web/dist"                 # 新增：构建好的前端目录
public_url = "https://eikasia.example.com"  # 已有：HTTPS 下用于 Secure cookie、分享链接
```

- `web_password`：非空字符串；支持现有 `{env:NAME}` / `{file:path}` 占位符；新增环境变量
  `EIKASIA_WEB_PASSWORD` 覆盖。不回退到 `server.token`。项目层不可设置 `server.*`（现有
  sanitize 已移除整张表，Web 字段沿用同一规则）。
- `web_dir`：静态根目录。支持环境变量 `EIKASIA_WEB_DIR`。绝对路径按原样；相对路径相对于
  提供该字段的配置文件所在目录（全局配置或 `--config` 指定的文件），不是进程 cwd。
- 校验（`Config::validate`）：
  - 设置 `web_password` 或 `web_dir` 时，`[server] http` 必须非空。
  - 设置 `web_dir` 时，`web_password` 必须非空（不能匿名提供 owner UI）。
  - 只设置 `web_password`、不设置 `web_dir` 合法：仅启用 `/web/*` 与 cookie 认证 API，
    静态页面可由外部自托管；启动时日志提示。
  - 启动时在绑定 HTTP 之前检查 `web_dir` 是否含 `index.html`；配置了 `web_dir` 但目录
    缺失或无 `index.html` 直接报错退出，避免"能打开但 404"的静默失败。未配置 `web_dir`
    时仅打印 `disabled static shell` 日志并继续提供 API；请求静态路径返回 `404`。
    运行期间目录不可读（例如热重载后失效）返回 `503 web client unavailable`；配置了目录
    但文件不存在仍按静态路由规则返回 `404`。
- `public_url` 以 `https://` 开头（大小写不敏感）时，Web cookie 加 `Secure`；
  未设置或为 `http://` 时不加 `Secure`。经 HTTPS 反代但未设置 https `public_url` 时浏览器仍可
  登录，文档要求公网部署务必设置 `public_url`；不要信任 `X-Forwarded-Proto` 来做认证判断。
- 密码热重载：配置重载后新密码立即生效；旧 cookie session 因 `password_tag` 不匹配自动
  失效（见 §5.1）。

### 4.2 三种访问形态

**本机**

```toml
[server]
http = "127.0.0.1:7421"
token = "..."           # HTTP 仍然要求 token（现有校验）
web_password = "..."    # 独立密码
web_dir = "web/dist"
```

浏览器打开 `http://127.0.0.1:7421/`，输入 Web 密码。loopback 明文可接受（仅本机）。

**LAN**

```toml
[server]
http = "0.0.0.0:7421"
token = "..."
web_password = "<长随机密码>"
web_dir = "web/dist"
```

启动时沿用现有的非 loopback 明文警告。推荐放在 Caddy/nginx 后做 TLS，或用 SSH 隧道
（`ssh -L 7421:127.0.0.1:7421 host`）后再用本机地址访问。Web 登录后拥有 owner 权限，
LAN 明文暴露等同于把主机控制权暴露给同网段，文档必须明确这一点。

**公网反向代理**

Caddy 示例：

```caddyfile
eikasia.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:7421 {
        flush_interval -1       # /events SSE 不缓冲
        transport http {
            read_timeout 1h
            write_timeout 1h
        }
    }
}
```

nginx 示例：

```nginx
server {
    listen 443 ssl http2;
    server_name eikasia.example.com;
    client_max_body_size 32m;       # 按 images.max_image_bytes 调整

    location / {
        proxy_pass http://127.0.0.1:7421;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 1h;       # SSE 长连接
        proxy_buffering off;         # SSE 不缓冲
    }
}
```

- 支持子路径反代（如 `https://host/eikasia/`）时，由反代剥离前缀再转发到 `eikasiad` 根路径
  （nginx `proxy_pass http://127.0.0.1:7421/;`；Caddy `handle_path /eikasia/*`）。前端资源
  使用相对路径（Vite `base: "./"`），API/SSE 由当前文档目录动态推导，因此 root 与剥离
  前缀两种部署都无需重新构建。
- 配置 `public_url` 与外部 URL 一致，用于 Secure cookie、`/share` 链接与 Origin 校验。
- 不要缓存 `/rpc`、`/api/*`、`/events`、`/web/*`；只缓存带 hash 的静态资源。
- 反向代理负责公网 TLS 终止；`eikasiad` 不内置 TLS。

## 5. 认证与访问模型

### 5.1 Web 密码与 cookie session

- 凭据：`[server] web_password`。只通过 `POST /web/login`（JSON body `{"password"}`）使用；
  **不接受**作为 `Authorization: Bearer` / `X-Eikasia-Token`，也不与 `server.token` 或
  paired token 互认。
- 登录校验：对配置密码做常量时间比较（沿用 `secret_eq` 语义）。失败计数使用全局固定窗口
  限流（60 秒内 10 次失败，超出返回 `429` + `Retry-After: 60`，成功登录重置）；不再额外按
  IP 限流，因为原始 HTTP handler 不信任代理转发的客户端 IP；公网可叠加反代层限流。
- 成功登录：生成 32 字节随机 token（hex/base64url），只把 SHA-256 hash 存入 SQLite：

```sql
CREATE TABLE IF NOT EXISTS web_sessions (
    token_hash   TEXT PRIMARY KEY,
    password_tag TEXT NOT NULL,      -- SHA-256(当前配置的 web_password)
    created_at   INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL
);
```

  - TTL 30 天（`WEB_SESSION_TTL_MS = 30 * 24 * 3600 * 1000`），每次使用滑动续期（写入
    频率限制到最多每分钟一次，避免每个 RPC 都写库）。
  - `password_tag` 让配置密码变更（含热重载）立即整体吊销旧 session；不匹配的 session
    行在鉴权时删除。`web_password` 被清空/移除同样使所有 session 失效。
  - 过期行在登录与校验时顺带清理。
- Cookie：

```
Set-Cookie: eikasia_web_session=<token>; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000[; Secure]
```

  `Secure` 条件同 `public_url` 以 `https://` 开头；未配置或为 `http://`
  时不带 `Secure`。登出写
  `Max-Age=0` 清除 cookie 并删除数据库行。

- 登出：`POST /web/logout` 需要 cookie + CSRF header；删除当前 session 行并清 cookie。
- 会话表持久化在现有 SQLite（`crates/eikasiad/src/store.rs`），daemon 重启后 cookie 仍有效，
  直到过期、登出或密码更换。Web UI 不提供 pairing code 兑换入口；pairing 管理界面
  属于 owner 功能（见 §5.4）。
  注意区分 `/share/<id>` guest 登录 cookie：它只保存在进程内存，daemon 重启后 guest 需重新
  输入分享密码，而分享本身及其密码在撤销前仍然有效。

### 5.2 cookie 鉴权范围

新增鉴权路径：请求带 `Cookie: eikasia_web_session=<token>` 且 session 有效时，等价于
`TokenScope::Full` + `Origin::Web`。

| 路由 | 匿名 | 有效 Web cookie | bearer token |
| --- | --- | --- | --- |
| `GET /health`, `GET /openapi.json` | ✓ | ✓ | ✓ |
| `POST /pair` | ✓（一次性 code） | ✓（同匿名） | ✓（同匿名） |
| `/share/*` | ✓（share cookie） | 独立 | 独立 |
| `GET /web/session` | ✓ | ✓ | ✓ |
| `POST /web/login` | ✓ | ✓ | ✓ |
| 静态 `web_dir`（`GET /`、资源） | ✓ | ✓ | ✓ |
| `POST /web/logout` | ✗ | ✓ + CSRF | ✗ |
| `GET /web/config` | ✗ | ✓ | ✓（owner bearer） |
| `GET /web/terminal` | ✗ | ✓ + 同源 `Origin` | 不开放（仅 cookie owner） |
| `POST /web/uploads` | ✗ | ✓ + CSRF | 不开放（仅 cookie owner） |
| `/rpc`、`/api/v1/*`、`/events`、`/stats`、`/api/v1/blob/*` | ✗ | ✓ | ✓ |
| 新增 RPC `fs.browse`、`workspace.get/set` | ✗ | ✓ | ✓（按 scope） |

- 现有 CORS 头保持 `Access-Control-Allow-Origin: *` 且**不**增加
  `Access-Control-Allow-Credentials`，浏览器跨源 fetch 不会自动带 cookie；静态响应与
  API 响应都不回显 Origin。
- 匿名访问受保护路由仍返回 `401 {"error":"unauthorized"}`；前端收到 401 时回到登录页。

### 5.3 CSRF / Origin 防护

只针对 **cookie 鉴权** 的修改请求：

- 所有非 `GET`/`HEAD` 的路由（`/rpc`、`/api/v1/*`、`/web/logout`、`/web/uploads`，
  以及未来任何 cookie 可用的写路由）必须带自定义头 `X-Eikasia-Web: 1`。缺少时返回
  `403 {"error":"csrf_required"}`。HTML form 无法设置该头；跨源 fetch 会先发 preflight，
  而现有 CORS 的 `Access-Control-Allow-Headers` 不包含 `x-eikasia-web`，preflight 被拒。
- 若请求带 `Origin`，校验其 host 等于请求 `Host` 头，或等于配置 `public_url` 的 host；
  不匹配返回 `403 {"error":"bad_origin"}`。`Sec-Fetch-Site` 若存在且为 `cross-site` 也拒绝。
- `POST /web/login` 要求 `Content-Type: application/json` 并做同样的 Origin 校验（但不需要
  `X-Eikasia-Web`，因为此时尚未持 cookie），避免登录 CSRF 和表单跨站提交。
- bearer token 鉴权的请求不受 CSRF 约束（没有环境凭据可被浏览器自动携带）。
- SSE `GET /events` 与 `GET /api/v1/blob/*` 属于读操作，不要求 `X-Eikasia-Web`；它们仍受
  SameSite=Lax 与无 credentialed CORS 保护。

### 5.4 owner 权限语义（无 Web 专属限制）

新增 `Origin::Web` 表示"通过 Web cookie 认证的 owner"。判断 owner 级别时视为与
`Origin::Local` 同级：

```rust
impl Origin {
    fn is_owner(self) -> bool {
        matches!(self, Origin::Local | Origin::Web)
    }
}
```

对现有检查的逐项映射：

| 现有检查 | `Origin::Remote`（bearer token） | `Origin::Web`（cookie owner） |
| --- | --- | --- |
| `shell.run` / `pair.*` / `share.*` 仅 Unix socket | 继续拒绝 | 允许 |
| `session.mode` `full` | 允许 | 允许 |
| `session.create`/`session.cd` cwd 围栏、`remote_workspace_root` | 继续限制在 daemon workspace 下 | 不围栏，可访问 daemon 主机可读写的任意目录 |

**安全后果（必须写进文档与配置模板）**：`web_password` 是完整的 owner 凭据。登录后可在
daemon 主机上执行任意 shell 命令（`shell.run`）、创建/吊销 pairing token、创建 share
链接、读写任意目录。因此密码必须独立且足够长（建议 ≥ 24 字节随机，放 `{file:...}` 或
环境变量中；配置文件权限 0600），公网必须 HTTPS，不要复用 `server.token`。这与用户明确
要求"不用限制"一致；若未来要收回权限，应增加显式的配置开关而不是默认收紧。

## 6. 后端新增接口

### 6.1 Web 路由

所有 `/web/*` JSON 响应带 `Cache-Control: no-store`；除注明外都需要 cookie（或 owner
bearer）鉴权。

| Method | Path | Auth | 说明 |
| --- | --- | --- | --- |
| `GET` | `/web/session` | 无 | `{web: true, authenticated: bool, version, csrf: "x-eikasia-web"}`；前端启动时探测登录态 |
| `POST` | `/web/login` | 无（密码） | JSON `{"password"}` → `200 {"ok":true,"expires_at":ms}` + `Set-Cookie`；`401 invalid_credentials`；`429 rate_limited` + `Retry-After` |
| `POST` | `/web/logout` | cookie + CSRF | 删除 session、清 cookie → `200 {"ok":true}` |
| `GET` | `/web/config` | cookie / owner bearer | 前端所需只读配置：`{layouts: {enabled: [...], default: "..."}, images: {max_prompt_images, max_image_bytes}, features: {...}, version}` |
| `POST` | `/web/uploads` | cookie + CSRF | 请求体为原始图片字节，`Content-Type: image/png|jpeg|gif|webp`；可选 `X-Eikasia-Filename`（basename，≤ 128 字符）。服务端用字节嗅探（现有 `image_mime`）判定类型并拒绝非图片 `415`；超过 `images.max_image_bytes` 返回 `413`；空 body `400`。成功 `201 {"blob": "<id>", "mime": "...", "bytes": n, "name": "..."}` |

`web_dir` 静态路由：

- `GET /`、`GET /assets/*` 等命中文件：按扩展名返回正确 MIME，带
  `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、
  `X-Frame-Options: DENY`、CSP（`default-src 'self'; script-src 'self'; style-src 'self'
  'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self';
  frame-src 'none'; object-src 'none'; base-uri 'self'`）。
- 带内容 hash 的 `assets/*`：`Cache-Control: public, max-age=31536000, immutable`；
  `index.html` 与 SPA fallback：`Cache-Control: no-cache`。
- SPA fallback：路径不以下列前缀开头，且不接受文件扩展名（或 `Accept` 含
  `text/html`）时返回 `index.html`：`/rpc`、`/api/`、`/events`、`/stats`、`/share`、
  `/pair`、`/web/`、`/asr/`、`/health`、`/openapi.json`。未知 API 路径仍返回 JSON 404，
  不被 SPA 吞掉。
- 安全：percent-decode 后拒绝 `..`、绝对路径、NUL、符号链接逃逸（`canonicalize` 后必须
  仍在 canonical `web_dir` 下）；目录请求不列目录；仅允许 `GET`/`HEAD`。
- `web_dir` 未配置时上述静态路径返回 404（API 仍可用）。
- 静态文件按 `Accept-Encoding` 协商 Brotli/gzip（支持 q 值、`q=0` 拒绝与通配符；权重相同时
  优先 Brotli），响应带 `Vary: Accept-Encoding` 与按编码区分的强 ETag（`-br`/`-gz` 后缀），
  支持 `304`/`HEAD`。不可压缩内容保持 identity。
- `/events` SSE 建立后先发送 `: connected` 注释帧，之后仅在有通知时发送事件，不发送周期性
  心跳。HTTP `/events` 订阅者落后导致事件总线丢弃时，服务端只累计 `BUS_LAG` 计数并继续，
  不向该连接发送 `stream.lagged`；前端重连后应通过 `session.attach {since_seq}` /
  `session.events` 补齐缺口。`stream.lagged` 由未过滤的 TCP/Unix 通知转发连接在总线丢弃时
  收到；过滤订阅不会收到其他 session 的全局 lag 通知。

### 6.2 新增 RPC / 协议扩展

沿用 `/rpc` 和 `/api/v1`；全部注册到 `api_catalog` 并保持"每个 method 有 dispatch arm"的
守卫测试。

| Method | Scope | Params | Result | 说明 |
| --- | --- | --- | --- | --- |
| `fs.browse` | `full`（保守设为 owner-only，Web cookie 为 Full） | `{path?: string, show_hidden?: bool, query?: string}` | `{path, parent?, entries: [{name, path, kind: "dir"|"file", git: bool}], truncated: bool, places: [{label, path}]}` | 服务端目录浏览，替代需要本机访问的 folder picker。无路径时用 session/daemon cwd 或 `$HOME`。路径不存在/无权限返回 `invalid_params`/错误；不跟随越界符号链接限制（owner 无围栏）。目录优先、自然名排序、隐藏文件默认不显示；最多 500 条并置 `truncated`；`query` 对当前目录名做大小写不敏感过滤。`places` 提供 home、根目录、当前 workspace/project、最近 session cwd。 |
| `workspace.get` | `read` | `{cwd: string}` | `ActiveWorkspace`（与 TUI `workspaces.json` 同结构） | 读取当前 workspace 的 pane sessions、focused、layout；未知 cwd 返回空状态 |
| `workspace.set` | `submit` | `{cwd, sessions: string[], focused?: string, layout?: string}` | 同 `workspace.get` | 写回同一份 `<data_dir>/workspaces.json`（schema 1 格式），与 TUI 共享；空 `sessions` 清除该 workspace 记录；layout 名称使用 TUI kebab-case 与现有别名（`dwindle`、`main-bottom` 等） |

- `workspace.get/set` 的存储语义与 `crates/eikasia-tui/src/tui/workspace.rs` 完全一致，包括
  workspace key（Git 仓库根 / 规范路径）、去重、focused 校验、空列表清除、旧 `grid` 布局
  迁移到 `fibonacci`。为避免两处实现漂移，将文件读写与类型提升到共享模块（如
  `eikasia-core::workspace`），`eikasia-tui` 与 `eikasiad` 共用。若实现时遇现有本地脏改动，只做最小
  抽取，不覆盖无关修改。
- `prompt.submit`（`SubmitParams.images: Vec<String>`）扩展：除现有文件路径外，接受
  `blob:<id>` 形式，仅对 owner origin（`Origin::Local` / `Origin::Web`，即 `POST /web/uploads`
  的产物）解析。校验 blob id 合法、长度 ≤ `images.max_image_bytes`、字节嗅探为允许的图片
  MIME，并复用现有 `images.max_prompt_images` 数量限制；检查顺序在进入 turn 前，失败返回
  `invalid_params`。其他来源继续只接受路径（保持现有沙箱/`external_directory` 语义）。
  `/api/v1/sessions/{id}/prompts` 复用同一逻辑，无需新字段。
- 图片展示继续用 `GET /api/v1/blob/{session_id}/{blob}`；cookie 鉴权通过后即符合现有
  session-scoped blob 检查（blob 被该 session 事件引用才可读）。提交前预览使用浏览器本地
  `URL.createObjectURL`，不请求服务器。

### 6.3 现有行为调整

- `http.rs` 鉴权顺序改为：先解析 cookie session（`web_authorized`），否则退回现有 bearer
  解析；两者同时存在时 cookie 优先（浏览器请求），但 `/web/uploads` 只认 cookie。
- 请求上下文增加 `Origin`：cookie → `Origin::Web`；bearer → 现有 `Origin::Remote`。
- `events` SSE：cookie 鉴权通过即可订阅；查询参数 `all=1`、`session_id=` 语义不变。
  前端重连后通过 `session.attach {since_seq}` / `session.events` 补齐断线期间事件。
- `stats`、`api/v1/methods` 自动覆盖新方法；`openapi.json` 增加 `/web/*` 路由与 cookie
  scheme 描述。
- 现有 HTTP 头解析已读取 `cookie` 头（为 share 准备），复用到 Web session；新增读取
  `x-eikasia-web` 与 `origin`。

## 7. 前端设计（`web/`）

### 7.1 技术栈与工程结构

- React 19 + TypeScript + Vite；包管理器用仓库现有 Node 生态（`npm`/`pnpm` 均可，
  锁定一个 lockfile，建议 `web/package.json` + `package-lock.json`）。
- 轻依赖原则：`react`, `react-dom`, `react-markdown`, `remark-gfm`, `remark-math`,
  `rehype-katex`, `katex`, `shiki`（代码高亮）, `mermaid`（按需动态加载）。不使用大型
  UI 框架，样式用 CSS Variables + CSS Modules/普通 CSS，保证视觉可控和包体轻。
- `clients/ts` 继续作为无依赖协议客户端；在浏览器中通过 `new EikasiaClient({ baseUrl, fetch })`
  复用，`fetch` 包装 `credentials: "same-origin"` 与 `X-Eikasia-Web: 1`。Web 专属路由
  （登录、上传、配置、目录浏览、workspace）放在 `web/src/api/`，不塞进通用客户端。
- 目录建议：

```
web/
  package.json  vite.config.ts  tsconfig.json  index.html
  src/
    main.tsx  App.tsx
    api/          client.ts session.ts web.ts
    auth/         LoginPage.tsx
    state/        store.ts events.ts workspace.ts transcript.ts
    layout/       geometry.ts PaneGrid.tsx layoutNames.ts
    panes/        Pane.tsx SessionPane.tsx TabbyTabs.tsx
    transcript/   Transcript.tsx Message.tsx ToolCard.tsx ApprovalCard.tsx InputCard.tsx Markdown.tsx DiffView.tsx
    composer/     Composer.tsx images.ts slashCommands.ts
    features/     sessions/ models/ context/ terminal/ browse/ worktrees/ projects/ tasks/ schedules/ plugins/ mcp/ shares/ pairing/ settings/ help/
    styles/       tokens.css base.css layout.css
    test/         layout.test.ts reducer.test.ts ...
```

- Vite 开发模式：`vite.config.ts` 把 `/rpc`、`/api`、`/events`、`/web`、`/health` 代理到
  `http://127.0.0.1:7421`（cookie 同源，无 CORS 问题）；生产 `vite build` 输出 `web/dist`。
- 构建：`make web`（`npm --prefix web ci && npm --prefix web run build`，或已有
  node_modules 时直接 build）。Rust 构建不依赖 Node；`web/dist` 不提交（加入
  `.gitignore`），发布/安装目标在需要时构建并安装（见 §10）。

### 7.2 数据流与状态

- 全局 store（小型自研 reducer + context，或 `useSyncExternalStore` 订阅）：
  - `auth`：未探测 / 未登录 / 已登录；401 自动跳登录。
  - `workspaces`：按 workspace key 缓存 `{sessions, focused, layout}`，切换 workspace 时
    用 `workspace.get` 加载，变更后 debounce 用 `workspace.set` 保存；与 TUI 实时共享
    （若 TUI 同时修改，下一次加载/聚焦刷新即可）。
  - `sessions`：`session.list {include_archived}` + `session.updated` / `session.deleted`
    通知增量更新；项目分组来自 `session.list.projects`。
  - `transcript[sessionId]`：由 `session.attach {tail, since_seq}` 的持久事件投影，再叠加
    SSE 流式通知（`message.delta`、`reasoning.delta`、`tool.started/completed`、
    `turn.completed` 等）。断线重连后从最后 `seq` 拉取缺口，不能只靠 best-effort SSE。
  - `pending`：审批/输入卡片来自事件 + `approval.list` + `tool.approval_required` /
    `input.required` 通知，响应后立即更新。
  - `models`：`model.list` 缓存与 `model.catalog` 更新；`project`/`task`/`schedule`/
    `integration`/`share`/`pair`/`mcp`/`plugin` 按需加载。
  - `draft`：输入框内容走 `draft.get`/`draft.set`（debounce + 本地即时状态），多端/多
    pane 共享。
- 所有HTTP调用统一错误处理：RPC error `code`（`unauthorized` 回登录；`busy` 显示冲突；
  `rate_limited` 显示重试倒计时；其余 toast/inline error）。
- SSE 连接参数：默认 `session_id=` 订阅当前打开的 pane sessions；工作区有全局通知
  （session.updated、config、plugin 等）需要全量时用 `?all=1` 或带当前所有打开 session
  的列表。单一 EventSource 按 pane 集合动态重连（EventSource 不能改 URL，变化时重建并
  `since_seq` 补齐）。

### 7.3 视觉与响应式（mobile-first）

- 设计 token：中性底色 + 单一强调色，浅色/深色/跟随系统；等宽字体用于代码与工具输出；
  正文用系统无衬线；圆角 8–12px、细边框、低阴影，信息密度接近 TUI 但留足触控空间。
- 断点：
  - `< 720px`（手机竖屏，mobile-first）：默认进入 **单 pane + 顶部 session tab 条**
    （Tabby 行为），左侧 session rail 收成抽屉；composer 固定在底部并处理
    `env(safe-area-inset-bottom)` 与虚拟键盘（`visualViewport`/`100dvh`）；审批/输入卡片
    在 pane 内显著置顶；触控目标 ≥ 44px。
  - `720px–1100px`（平板/窄窗）：保留所选 pane layout，但 panes 设置最小宽高；当几何
    结果使 pane 小于阈值（如 280×200）时该 workspace 临时降级为单 pane + tab 条，不丢弃
    用户选择的 layout。
  - `> 1100px`（桌面）：完整多 pane 布局与左侧可折叠 rail。
- 用户可随时手动切换 layout（等价 TUI `Space l` 或命令面板）；手机上的默认行为是
  mobile 适配，不覆盖已保存的 layout（保存的 layout 仍在，宽屏恢复）。
- 可访问性：完整键盘导航（命令面板、picker、approval 决策快捷键）、可见焦点环、
  `aria-live` 状态提示、`prefers-reduced-motion` 关闭动效。
- 多套布局设计即 §8 的 TUI 布局，不做额外的 Workbench/Focus 预设。

### 7.4 功能覆盖（对齐 TUI 与 daemon）

29 个核心命令全部有 Web 入口（命令面板 + 快捷键/slash + 可见按钮），并按 RPC 面补齐
TUI/daemon 主要面板：

| 领域 | Web 能力 | 主要 RPC / 路由 |
| --- | --- | --- |
| 认证 | 登录、登出、会话过期回登录 | `/web/session`, `/web/login`, `/web/logout` |
| Workspace / 布局 | 10 种 TUI layout、pane 增删/聚焦/轮换、workspace 切换与持久化 | `workspace.get/set`, `/web/config` |
| Session rail / 项目 | 列表（含归档）、按项目分组、搜索、新建、打开/聚焦、重命名、归档/取消归档、删除、fork、导入/导出 | `session.list`, `session.create`, `session.rename`, `session.archive`, `session.delete`, `session.fork`, `session.import/export` |
| 目录选择 | 服务端目录浏览器（breadcrumb、路径输入、隐藏文件开关、places、搜索过滤）、在此新建 session、切换 session cwd、`project.open` | `fs.browse`, `session.cd`, `session.create`, `project.open` |
| 对话 | attach/history 分页、流式 assistant/reasoning、tool call/result 卡片、图片、错误、turn 状态、排队提示、取消 turn、队列清空 | `session.attach`, `session.events`, `prompt.submit`, `prompt.cancel`, `session.timeline`, `session.btw`, `session.goal` |
| 审批与输入 | hunk 级 patch 审批（approve/deny/always、once/session/project/user、理由、勾选 hunk、revise/apply/reject）、question 选项/自由回答 | `approval.list`, `approval.respond`, `input.respond`, `patch.get/revise/apply/reject`, `project.inbox` |
| Composer | 多行输入、slash 命令、草稿持久化、草稿历史、图片选择/拖拽/粘贴、@ 文件/图片 picker（可选）、模式/模型/agent 切换、interrupt policy | `draft.get/set`, `prompt.submit`, `picker.query/preview`, `session.mode/model/plan_model/agent`, `session.interrupt` |
| 模型与上下文 | 模型列表/刷新/选择、上下文 ledger、compact、clear、pin/drop（如 RPC 可得） | `model.list`, `model.use`, `context.info`, `context.compact`, `context.clear` |
| 会话操作 | 详情（cwd/worktree/todos/origin）、workspace diff、全文搜索、undo/redo、revert、rewind/rewind_to、worktree 创建/删除、ready/集成队列 | `session.todos`, `session.diff`, `session.undo/redo/revert/rewind/rewind_to`, `session.worktree.create/remove`, `session.ready`, `integration.list/continue` |
| 终端 | 交互式 PTY shell：xterm.js、窗口自适应、输入/输出/退出状态、重连；在 session cwd 运行并随面板关闭清理进程组 | `GET /web/terminal` WebSocket（仅 cookie owner，Unix） |
| 项目/任务/调度 | project coordinator、inbox、task 列表/创建/分配/取消、schedule 列表/新增/删除 | `project.*`, `task.*`, `schedule.*` |
| 扩展/诊断 | MCP 列表/重载/开关、插件列表/设置/命令/日志/doctor/启停/UI 渲染（按能力降级）、LSP workspace、stats、doctor report、config reload | `mcp.*`, `plugin.*`, `lsp.workspace`, `stats`, `doctor.report`, `config.reload` |
| 共享/配对（owner 功能） | 创建/查看/停止 share（展示 URL 与一次性密码）、创建/列出/吊销 pairing code/token | `share.*`, `pair.*` |
| 设置/帮助 | 主题、字号、默认布局偏好（本地）、快捷键与命令帮助、连接状态 | 本地存储 + `/web/config` |
| Voice（可选） | 若实现，使用浏览器录音分块上传 `/asr/*/pcm`；不作为首期阻塞项 | `/asr/<id>/pcm`, `asr.start/finish/cancel/status` |

- 命令面板（`Ctrl+P` / 移动端按钮）沿用 TUI 命令语义：29 个核心命令 +
  Web 特有命令（切换 layout、命令面板、workbench 面板、登出等），每项显示快捷键/slash。
- 粘贴和渲染：Markdown（GFM、表格、代码块高亮、数学公式 KaTeX、mermaid 图懒渲染、
  相对图片路径通过 blob 图片路由或 Markdown 指示渲染）；原始 HTML 不执行（防 XSS）。
- 主题、字号本地保存；resize 手柄/拆分可留给后续，layout 选择走 TUI 几何算法，不手拖
  任意分栏。

### 7.5 图片流程

1. 用户选择文件/拖拽/粘贴 → 前端限制数量（`max_prompt_images`）与大小
   （`max_image_bytes`），本地预览。
2. 逐个 `POST /web/uploads`（`Content-Type` 实际类型，`X-Eikasia-Web: 1`）→ 得 `{blob, mime,
   name}`；失败则保留在 composer 并标错。
3. `prompt.submit {session_id, text, images: ["blob:<id>", ...]}`；daemon 在 turn 开始前
   解析为 `ImageAttachment` 并写入 user message + BlobStore。
4. 历史中的图片通过 `GET /api/v1/blob/{session_id}/{blob}` 加载（cookie 自动携带），懒加载
   并缓存；无 blob 的旧事件兼容 base64 `data` 字段。
5. 上传但未提交的 blob 成为孤儿，由现有 blob GC/保留策略回收；不写入 session 事件。

### 7.6 终端面板

- `GET /web/terminal?session_id=<id>&cols=<cols>&rows=<rows>` 以 owner cookie 升级为
  WebSocket（仅 Unix），在 session cwd 启动 `$SHELL`（回退 `/bin/bash`、`/bin/zsh`、
  `/bin/sh`）连接的伪终端，设置 `TERM=xterm-256color` 与 `COLORTERM=truecolor`。只接受
  cookie owner 与同源 `Origin`，bearer token 被拒；未知 session 返回 404。
- 前端使用 xterm.js + fit addon，按容器自适应并发送 resize；二进制帧承载原始 PTY 输出，
  文本 JSON 帧承载 `input` / `resize` 以及 `ready` / `error` / `exit` 状态。面板页脚显示
  连接状态与退出码，支持重新启动 shell；关闭面板或断线会挂断并回收 shell 进程组。
- `shell.run` 仍作为一次性非交互命令接口保留，终端面板不再使用它。

## 8. 布局系统（与 TUI 完全对齐）

### 8.1 来源与持久化

- 可用布局列表来自配置 `[layout] enabled`（`Config::layout.enabled`），大小写不敏感，
  `_` 可换 `-`；缺省顺序为：
  `stack-up, fibonacci, fibonacci-diagonal, grid, rows, stack-down, hacker, tabby,
  columns`，默认启动使用第一项。
- 名称、别名与 TUI 一致：`fibonacci-diagonal` 接受 `dwindle`/`fibonacci-dwindle`；
  `stack-up` 接受旧名 `buttom`/`bottom`/`main-bottom`/`bottom-master`；`columns` 接受 `column`/`columns-only`/`col`；
  `rows` 接受旧名 `horizontal`/`stack-hori`/`stack-horizontal`（旧 `workspaces.json` 也读作
  `rows`，写回用 `rows`）；`stack-down` 接受旧名 `stack-vert`/`stack-vertical`。
- 每个 workspace 持久化 `{sessions, focused, layout}` 到 `<data_dir>/workspaces.json`
  （schema 1），与 TUI 共享：
  - workspace key：Git 仓库根（linked worktree 归主 worktree 根）/ 非仓库目录的规范路径；
  - 空 session 列表清除记录；旧格式 `grid` 迁移为 `fibonacci`；保存的 layout 已被
    `[layout] enabled` 禁用时回退到启用列表第一项；
  - 打开 workspace 时过滤已失效的 session id；focused 不在列表中则置空；
  - 旧记录无 layout 时不钉死，跟随 `[layout] enabled[0]`。
- Web 通过 `workspace.get/set` 读写同一份数据，不另存 localStorage（仅 UI 偏好如主题/字号
  放 localStorage）。

### 8.2 几何算法映射

TUI 在字符网格上用整数矩形计算（`crates/eikasia-tui/src/tui/app/mod.rs` 的
`layout_pane_rects` 及辅助函数）。Web 在容器像素坐标上使用相同约束与比例，用 JS 计算
每个 pane 的矩形并绝对定位（`ResizeObserver` 触发重算）：

- **StackUp**：master pane（pane 0）占底部 50% 高度、全宽；其余 pane 在其上方的
  50% 区域内**横向并排**，等分宽度，余数给最后一个 pane。master 仍排在 pane 序第 0。
- **Rows**：`columns` 的转置对偶：2 个 pane 沿高度均分；3 个及以上首行约一半高度，
  其余按 `2 的幂` 权重递减（累计取整，与 `columns` 同公式），Web 可带最小行高并允许纵向滚动。
- **StackDown**：master 顶部 50% 全宽；其余 pane 在下方**横向并排**，等分宽度。
- **Fibonacci**：从剩余矩形反复切 50/50，切割方向按 pane 序号循环
  `左(竖切) → 上(横切) → 右(竖切) → 下(横切)`，pane 依次取各次切割的一半，最后一片填满
  剩余矩形（形成螺旋，pane 0 为左侧全高一半）。
- **FibonacciDiagonal**：每片取剩余矩形的左/上半，切割方向交替水平/垂直（偶数次竖切取
  左半，奇数次横切取上半），最后一片填满剩余，panes 向右下角阶梯收拢。
- **Grid**：`cols = ceil(sqrt(n))`，`rows = ceil(n / cols)`；整个网格在容器内居中（多余
  空间均分到上下左右），最后一行不满时向右偏移 `(cell_w + offset_x) * empty / 2` 使该行
  居中。
- **Hacker**：每张卡片 80% 宽、80% 高；第 `index` 张按"后面的卡片层叠"公式：
  `back = count - index - 1`，初始偏移 `(容器 1%, 1%)`，每层步进
  `(宽度/32, 高度/32)`；若卡片越界则单位置居中容器。**绘制顺序**把 focused pane 放最后
  （z-index 最高）；点击非顶层卡片时聚焦对应 pane。
- **Tabby**：不显示并排 pane，只有当前 focused pane 占满区域，顶部/底部一条 session
  tab 条切换；状态点（审批/输入/运行）显示在 tab 上。
- **Columns**：所有 pane 一行占满高度；1 个占满宽；2 个各 50%（奇数像素给左）；≥3 个
  首列占 50%，其余按权重 `2^(k-1) ... 1` 几何递减，累计取整；极窄时每个可见列至少保留
  最小宽度并允许横向滚动（TUI 在宽度不足时丢弃末尾 pane；Web 用最小宽度 + 横向滚动
  保持可访问性，不改变宽屏几何）。
- **焦点与 attention**：focused pane 有明确边框/标题高亮；等待审批/输入/error/running
  的 pane 在标题和 tab 上显示状态标记；点击 pane 聚焦并更新 `focused`，同步持久化。
- **快捷键**：daemon 把按 `[keys]` 解析好的共享 keymap 放进 `/web/config`，Web 与 TUI
  使用同一份默认表和覆盖；`Ctrl` 在 macOS 同步按 `Cmd` 匹配，输入框内只响应 Global
  键位、不吞普通字符。Web 专属的 `:`（命令面板）、`i`（聚焦输入框）、`?`（帮助）保持
  裸键，不占用 TUI 键位；leader 前缀与提示随配置变化，右上角/菜单/帮助/命令面板的
  键位提示均由 keymap 生成。

## 9. 安全与威胁模型

- **凭据边界**：Web 密码 = owner；泄露等价于主机被控（见 §5.4）。建议长随机密码、文件
  权限 0600、公网 TLS、反代限流；配置模板中显式提示。
- **cookie**：HttpOnly、SameSite=Lax、Path=/、HTTPS 下 Secure；token 只存 hash；TTL
  30 天滑动；登出与改密立即失效；session 表不含明文。
- **CSRF**：写请求要求 `X-Eikasia-Web: 1` + Origin/`Sec-Fetch-Site` 校验；CORS 不开启
  credentialed；登录要求 JSON。
- **XSS**：React 默认转义；Markdown 关闭原始 HTML；CSP 限制脚本/连接源为 self；图片
  只经服务端嗅探后的同源 blob 路由或 `data:`/`blob:` 本地预览。
- **上传**：大小上限（`images.max_image_bytes`）、数量上限、字节嗅探白名单 MIME、随机/
  content-addressed 存储；上传端点仅 cookie owner。
- **静态资源**：路径穿越/符号链接逃逸拒绝；不列目录；SPA fallback 不吞 API 路径；
  安全响应头。
- **登录速率**：全局窗口限流（与 share/pairing 一致）；反代可再加 per-IP 限制。反代头
  不被用于授权判断。
- **与现状一致**：`/share` 访客仍受限（不能 full mode、只投影消息）；pairing scoped
  token 的既有远程限制不变。Web owner 的放开只作用于 cookie 会话。

## 10. 构建、安装与打包

- `make web`：构建 `web/dist`（若无 node_modules 先 `npm ci`）；需要 Node ≥ 20。
- `make build` / `make build-install`：**不**强制构建前端（Rust 开发可离线）；若
  `web/dist` 已存在则安装目标一并复制。
- `make install`：安装前端到 `$(PREFIX)/share/eikasia/web`（`dist` 内容），并确保默认配置
  示例/文档给出 `web_dir = "~/.local/share/eikasia/web"`（或用户自行指向 `web/dist`；
  相对路径解析见 §4.1）。不修改用户现有配置。
- 打包（deb/rpm/tar/Homebrew）：若发布环境有 Node，`make dist` 先构建 `web/dist` 并
  随包安装到 `/usr/share/eikasia/web`（brew: `$(prefix)/share/eikasia/web`）。默认情况下
  缺 Node 或缺 `web/dist` 只打印 warning 并在包中省略静态客户端（deb/tar/rpm/Homebrew
  manifest 均按目录是否存在决定是否打包），以兼容无 Node 的 CI/开发环境；需要确保发布包
  必含 shell 时在 `make package/install/dist` 显式传 `WEB_REQUIRED=1`，此时缺 npm 或缺
  `web/dist` 会直接失败。文档说明包内默认 `web_dir` 位置。`web/dist` 不进入 git。
- `config.tmpl.toml` 与 `docs/config.md` 增加 `web_password` / `web_dir` 说明与安全警告；
  `docs/http-api.md` 增加 Web 路由、cookie 认证、CSRF 与反代说明；`docs/DESIGN.md` §1
  的非目标从 "GUI / Web 前端" 改为指向本文件（Web 客户端不嵌入 `eikasiad`）。

## 11. 测试与验收

**Rust**

- 配置：`web_password`/`web_dir` 校验（缺 http、缺密码、项目层不可设置、env 覆盖、
  相对路径解析、`public_url` https 决定 Secure）。
- store：web session 创建/查找/滑动续期/删除/过期清理/`password_tag` 不匹配拒绝。
- HTTP：登录成功/失败/限流 429；cookie 鉴权访问 `/rpc`、`/api/v1`、`/events`；缺失/
  错误 `X-Eikasia-Web` 403；错误 Origin 403；bearer 不受 CSRF 约束；登出清 cookie。
- owner 语义：`Origin::Web` 可用 `shell.run`、`pair.*`、`share.*`、`session.mode full`、
  可创建/切换 workspace 外目录；`Origin::Remote` 仍受限 owner-only 方法与 workspace 围栏
  （回归测试）。
- 静态服务：文件 MIME、index 缓存头、资源 immutable、SPA fallback 白名单、`..`/编码
  穿越/符号链接逃逸拒绝、未知 API 仍 JSON 404、无 `web_dir` 时 404。
- 上传与图片：合法 png/jpeg 成功且 `blob:` 提交后事件带 blob；非图片 415；超大 413；
  数量超限拒绝；`blob:` 在 Remote origin 被拒；图片 blob 读取受 session 引用约束。
- `fs.browse`：目录/文件标记、隐藏文件、排序、截断、不存在路径错误、`places`。
- `workspace.get/set`：与 `eikasia-tui` 共享格式迁移（旧 `grid` → `fibonacci`、别名
  `dwindle`/`main-bottom` → `stack-up`）、空列表清除、去重与 focused 校验、禁用布局回退。
- `api_catalog` / OpenAPI：新方法注册、scope、REST/文档一致；现有守卫测试通过。
- `cargo fmt --all -- --check`、`cargo test`（至少 eikasia-core/eikasiad/eikasia-tui 相关包）。

**前端**

- Vitest + Testing Library：layout 几何函数用与 TUI 相同的输入生成黄金 rect 断言（每种
  布局 n=1..6、窄/宽容器）；事件归约/流式拼接/断线 `since_seq` 补齐；认证跳转与 401；
  上传流程；审批/输入交互；workspace 持久化防抖。
- 可访问性/响应式：手机断点默认单 pane、桌面恢复所选 layout；键盘焦点与命令面板测试。
- `npm run typecheck`、`npm run test`、`npm run build`；构建产物无 `web/dist` 未跟踪文件。

**端到端（假 provider + 临时 `eikasiad`）**

- 登录拿 cookie → 建 session → 提交 prompt → SSE 流式回复 → 审批/输入响应 → 刷新后
  cookie 仍有效 → 登出失效。
- 上传图片作为 `blob:` 提交并渲染；`/web/terminal` 交互式 PTY 终端（输入、resize、退出与断线清理）；`fs.browse` 新建 session。
- Web 与 TUI 共享 `workspaces.json`：一边改 pane/layout，另一边重载可见。
- 反向代理（本地 Caddy/nginx 或模拟 Host/Origin）下 HTTPS/子路径/SSE 不缓冲验证。

## 12. 实施顺序

1. **后端地基**：`ServerConfig` 新字段 + env/校验/模板；store `web_sessions`；HTTP cookie
   会话、`/web/login|logout|session|config`、CSRF/Origin；`Origin::Web` owner 映射；
   静态 `web_dir` 服务与安全头。
2. **协议补充**：`fs.browse`、`workspace.get/set`（与 TUI 共享模块）、`blob:` 图片解析、
   `/web/uploads`；更新 `api_catalog`/OpenAPI/测试。
3. **前端骨架**：Vite/React 工程、登录页、cookie API 客户端、SSE 客户端、workspace
   布局引擎与持久化、session rail/composer/transcript 基础流式对话 + 审批/输入。
4. **完整功能面**：models/context/diff/undo/fork/worktree/terminal/browse/projects/tasks/
   schedules/integrations/shares/pairing/mcp/plugins/stats/settings/help 与命令面板。
5. **布局与移动端打磨**：10 种布局像素级核对、Tabby、Hacker 交互、手机断点与触控、
   主题、无障碍。
6. **构建/安装/文档与验收**：Makefile 目标、安装布局、`config.tmpl.toml`、`docs/config.md`、
   `docs/http-api.md`、`docs/DESIGN.md` 链接、E2E 与全套检查。

## 13. 已知限制

- 交互式终端仅支持 Unix daemon（Windows 返回 `501`）；同一会话可同时打开多个独立 shell。
- 插件自定义 UI（`plugin.ui.render/pick/action`）在 Web 只能渲染结构化/文本形式，
  不能运行原生 GUI 组件。
- 移动端在极窄/极短容器下为保证可用性会临时降级为单 pane/Tabby 或最小尺寸滚动，
  与 TUI 在字符数不足时丢 pane 的退化方式略有不同。
- Voice 录音未纳入首期；`/asr/*` 路由与 cookie 鉴权自然可用，后续可接 MediaRecorder。
- 未做离线 PWA/推送通知；通知沿用浏览器 Notification API 作为可选增强。