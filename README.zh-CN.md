# Harness Relay MCP

[English](README.md) | 简体中文

**让外部 Agent 委派并持续监控 DeepSeek Harness 任务。**

让任何支持 MCP 的 Agent 向 DeepSeek Harness 委派长时间任务，并持续监控直至完成。

Harness Relay MCP 将 MCP 客户端直接连接到 DeepSeek Harness 原生会话与事件模型。推荐形态是安装为 Harness 树外内部 bundle；它不包装 CLI、不修改 Harness 源码，也不接管 Harness 进程。

```text
MCP Agent
   │
   ├─ start_run ── Provider / 模型 / 推理强度 / preset / 权限
   │
   ├─ status_run / wait_run / steer_run / cancel_run
   │
   └─ 持久结果 + 原生 Harness Web 会话链接
```

## 定位：Harness 控制平面，而不是模型包装器

Harness Relay MCP 是独立的第三方项目，并非由 DeepSeek AI 开发、背书或提供支持。

> **这不是 DeepSeek 模型包装器，而是 DeepSeek Harness 的 MCP 控制平面。**

请区分三种完全不同的接入方向：

- DeepSeek Harness 官方仓库当前记录的是 [`mcp-client`](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/README.md)，用途是让 Harness 消费外部 MCP Server；这与把 Harness 暴露为可由 MCP 控制的工作 Agent 方向相反。
- 简单 DeepSeek MCP Server 直接调用模型 API 并返回模型输出，不会进入 Harness 原生会话、插件、工作区、权限和事件生命周期。
- Harness Relay MCP 连接现有的官方 Harness Host，把该 Host 的原生能力提供给外部 MCP Agent。

截至 2026-08-20，官方 [`dsh` 启动器源码](https://github.com/deepseek-ai/deepseek-harness/blob/master/apps/cli/src/args.ts)只提供 profile 启动和插件管理，没有记录可对外控制 Harness 的 `dsh mcp` Server 命令。DeepSeek Harness 仍处于开发者预览阶段，依赖本对比前应重新核对官方仓库。

**对比核验日期：2026-08-20。**

| 能力 | 当前官方 Harness | 简单 DeepSeek MCP | Harness Relay MCP |
|---|---|---|---|
| 主要方向 | Harness 消费 MCP 工具 | MCP 客户端调用 DeepSeek 模型 | MCP 客户端控制运行中的 Harness Host |
| 原生 Harness 会话和事件 | 内部原生存在，但没有通过文档化 MCP Server 对外提供 | 不支持 | 支持 |
| Harness 插件、工具和沙箱 | Harness 内部原生能力 | 不支持 | 由 Harness 原生执行 |
| Provider/模型/推理强度/preset | Harness UI 和 API 内可用 | 通常只有少量固定模型参数 | 从 Host 发现并选择 |
| 原生权限 preset | Harness 内部行为 | 没有工作区权限体系 | `read-only`、`workspace-write`、`danger-full-access` 及启用后的原生自动审查 |
| 长任务生命周期 | 在 Harness 内操作 | 通常一次请求返回一次结果 | 启动、查询、等待、纠偏、回复、取消、重新打开 |
| 持久监控和恢复 | Harness 保存会话历史 | 通常没有 | Relay 运行标识、幂等、对账和重启恢复 |
| Harness Web 会话链接 | 原生 UI | 没有 | 返回并可验证 |
| 安装与维护 | 只使用 Harness 时最低 | MCP 方案中最简单 | 组件更多，需要持续适配 Harness |

### 如何选择

- 只需要分类、提取、总结或快速第二意见，而且模型文本输出已经足够时，使用简单 DeepSeek MCP Server。
- 任务必须在 DeepSeek Harness 内运行，并需要已登记工作区、工具、插件、Provider 目录、原生权限、持久会话、长任务监控、故障恢复或 Web 查看时，使用 Harness Relay MCP。
- 不要仅为替代一次普通 Chat Completions 请求而安装 Relay；额外的 Host、状态、认证和 proxy 层不会在这种场景中产生足够的控制面价值。

## 主要能力

- 使用 Harness 原生会话和持久事件，不解析 CLI 输出。
- 完整异步生命周期：启动、查询、等待、纠偏、回复、取消和重新打开。
- 在首条任务提示词前选择 Provider、模型、推理强度、Agent preset 和原生权限。
- `start_run` 与 `start_review` 默认使用 Harness 原生自动审查（`auto`），也支持显式指定 `read-only`、`workspace-write`，以及由主分配方按需提权至 `danger-full-access`（携带 `confirmedDangerousPermission: true`）。
- 支持有序文本和内联图片提示词，并对 base64 和大小进行有界校验。
- 持久保存运行标识，MCP Server 重启后可恢复监控。
- 返回可直接打开指定会话的 Harness Web 链接。
- 兼容 Codex、Claude Code、OpenCode、Cursor、Google Antigravity 及其他符合标准的 MCP 客户端。
- 内部 bundle 使用 Harness 0.1.2 的直接 Typert Gateway 和原生权限服务；外部 Agent 通过认证 HTTP 或无状态 stdio proxy 调用。
- 保留独立 `dsh-relay` 模式用于旧版 Harness 和显式回滚。

## 运行要求

- Node.js `^22.19` 或 `>=24`。
- 内嵌模式使用绑定到 `127.0.0.1` 的 Harness Web 或 Desktop 宿主。Relay 0.2.20 已验证 Harness `0.2.2-rc.5`，并保留 `0.2.1-alpha.5` 的兼容声明。`0.2.3-alpha.1` 的 npm 包存在 Cordis 导出缺失，该版本的验证使用了对应标签的源码构建产物。`0.2.2-rc.5` 和 `0.2.3-alpha.1` 需要 Node.js `>=24.9.0`。
- Harness `0.2.3-alpha.4`、`0.3.0-rc.3` 和 `0.4.0-alpha.1`（`0.4.x`）需要 Node.js `^24.22.3 || >=26.13.1`。Harness 从 `0.2.3-alpha.4` 起将模型目录迁移到 `models/catalog`，并在 `0.4.0-alpha.1` 中移除 `session/page`，统一使用 `session/events`。Relay 仅在宿主缺少新入口时分别回退到 `session/modelCatalog`、`session/page` 以及 `session/openWorkspacePath`（优先使用 `desktopFiles/open`）。若 `doctor` 显示已连接但 `list_capabilities` 报旧入口不可用，请更新实际连接的宿主中的 Relay，待任务结束后重启该宿主，再用 `list_capabilities` 核对模型列表、默认模型和预设。 [Harness 0.3.0-rc.3 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3)
- 独立兼容模式要求已在本机回环 HTTP 地址运行的 DeepSeek Harness Web Host。
- 目标工作区必须已在 Harness 中登记，或属于明确配置的允许根目录。

默认 Host 地址：

```text
http://127.0.0.1:3080/
```

## 安装

换电脑后先在本机启动 Harness 的 `web` profile，再安装使用的客户端。Codex、Cursor 和 Antigravity 共用一个 Relay 版本和委派 Skill。用 `.tgz` 安装时保留解包得到的 `package/` 目录结构，其中包含 `dist/`、`skills/` 和各客户端清单。桌面客户端需要能通过 `PATH` 找到 `node`。

### 安装为 Harness 内部 bundle（推荐）

使用 Harness 官方 profile 命令从 npm 安装已发布包，检查组合后的配置，再启动该 profile：

```powershell
dsh plugin --profile web add harness-relay-mcp
dsh --profile web --dump-config
dsh --profile web
```

离线安装或需要锁定本地文件时，可下载 Release tarball，并将第一条命令中的 `harness-relay-mcp` 替换为本地 `.tgz` 路径。

配置输出应包含 `id: harness-relay-mcp` 和 `name: 'harness-relay-mcp'`。因此 Harness 插件列表显示为无斜杆的 `harness-relay-mcp`。如果 `dsh web` 已在运行，安装或升级后需要重启该 Host 才会加载新 bundle。启动后，bundle 会继续在兼容路径 `$DSH_HOME/plugins/dsh-relay/web/relay-endpoint.json` 发布不含密钥的端点描述；Bearer token 单独保存在 Host 专属状态目录。

卸载不会取消已提交的 Harness 任务：

```powershell
dsh plugin --profile web remove harness-relay-mcp
```

不要把 Relay 再配置进同一 Harness 的 MCP client，否则会形成 `Harness → Relay → Harness` 递归。

### 安装 Codex 插件

Codex 插件是外部调用层，不能替代前面的 Harness 内部 bundle。先确认 `dsh --profile web` 已加载 `harness-relay-mcp`，再从本仓库 Marketplace 安装 Codex 插件：

```powershell
codex plugin marketplace add tonytanglab/deepseek-harness-relay-mcp
codex plugin add deepseek-harness-relay@harness-relay
codex plugin list
```

第一条命令登记本项目的 GitHub Marketplace；第二条命令从 npm 获取同版本插件包，并为 Codex 加载 `.mcp.json` 与 `delegate-to-deepseek-harness` Skill。Codex 侧只启动无业务状态的 `dist/dsh-relay-proxy.mjs`，它通过端点描述连接已经运行的 Harness 内部 bundle；这个流程不会修改 DeepSeek Harness 源码、`web` profile 的内部 bundle 配置或 `cordis.patch.yml`。

若更新后原生工具消失，且 Codex 报 `connection closed: initialize response`，先检查任务引用的缓存目录是否仍包含 `dist/dsh-relay-proxy.mjs`。新缓存目录存在不代表运行中的宿主已切换。使用桌面应用对应的 Codex CLI 从已确认的 Marketplace 重装；如果新任务仍引用已移除的缓存，保存进行中的工作后重启应用。必须验证原生 `doctor` 和工具目录后再宣称恢复，不得改用临时 Relay 客户端。

如果 personal Marketplace 指向本地源码目录，Codex 安装器只复制现有文件，不会运行 TypeScript/esbuild 构建。每次拉取源码后必须先在该目录执行 `pnpm run prepare:codex-local`；命令会构建并校验三套 `dist` 产物的内嵌版本及 proxy 的完整工具目录，然后才能生成 cachebuster 并执行 `codex plugin add`。否则可能出现 manifest 和安装记录显示新版、实际 MCP 进程仍运行旧 bundle 的假升级。正式使用优先采用上面的仓库 Marketplace/npm 安装路径。

需要使用尚未发布到 npm 的 `.tgz` 时，把它解包到固定目录，在 `package/` 同级创建 `.agents/plugins/marketplace.json`。

```json
{
  "name": "harness-relay-local",
  "plugins": [{
    "name": "deepseek-harness-relay",
    "source": { "source": "local", "path": "./package" },
    "policy": { "installation": "AVAILABLE", "authentication": "ON_INSTALL" }
  }]
}
```

将下列命令中的路径指向包含 `.agents/` 和 `package/` 的目录。用同一源码版本重新构建并更新时，在暂存包的 `.codex-plugin/plugin.json` 版本上附加新的 `+codex.YYYYMMDDhhmmss` 缓存标识。

```powershell
codex plugin marketplace add <解包目录>
codex plugin add deepseek-harness-relay@harness-relay-local
```

#### Codex 内置 MCP 的生成规范（不要写错入口）

Windows 偶发控制台弹窗还需检查 Harness 本体：启用原生 Job 子进程管理时，Node runner 必须设置 `windowsHide: true`，原生 `CreateProcessW`/`CreateProcessAsUserW` 目标必须使用 `CREATE_NO_WINDOW`。仅更新 Relay 或修复 Harness 的普通 spawn 回退入口不足以覆盖这条路径；更新 Harness 后须重启实际 Host，并验证控制台可见性及输出、退出和清理行为。

Codex 插件 manifest 必须同时引用 Skill 和包内 MCP 声明：

```json
{
  "skills": "./skills/",
  "mcpServers": "./.mcp.json"
}
```

随插件发布的 `.mcp.json` 必须使用下面的相对入口：

```json
{
  "mcpServers": {
    "harness-relay-mcp": {
      "command": "node",
      "args": ["./dist/dsh-relay-proxy.mjs"],
      "cwd": "."
    }
  }
}
```

`cwd: "."` 由 Codex 解析到当前已安装插件的版本根目录。不要写开发机绝对路径或 `%USERPROFILE%\.codex\plugins\cache\...` 版本缓存路径；不要在 Codex 用户 `config.toml` 再注册第二份同名 MCP。最重要的是，Codex 只能启动 `dsh-relay-proxy.mjs`：不能指向 `dsh-relay-harness.mjs`（Harness 内部 bundle），不能指向会另建独立控制面的 `dsh-relay.mjs`，也不能由 Agent 手工启动第二个 Harness Web。proxy 通过 `$DSH_HOME/plugins/dsh-relay/web/relay-endpoint.json` 发现 authority；从 0.2.8 起，只有旧 owner 可证明已死亡且回环端口确认空闲时，proxy 才会复用上一任 embedded Host 发布的精确启动契约安全拉起 Harness。端口已占用或无法探测时仍安全失败。客户端配置不保存 bearer token。

安装后新建 Codex 任务，正确调用链是：

```text
doctor → list_workspaces → list_capabilities
  → start_review（分析或审核）或 start_run（明确委派写入时声明 writeScope）
  → wait_run（循环到终态）→ 读取 assistantText → 主进程复核
```

上述操作只能直接调用已安装插件暴露的原生 MCP 工具；严禁生成临时 `.tmp/harness-*-call.mjs`，也不得通过 `node`、PowerShell、Python 或其它 shell 调用、轮询 Relay，否则会绕过托管后台传输，并可能在 Windows 弹出可见控制台。若原生工具不可用，应修复或重装插件并新建 Codex 任务，不能回退到 shell 客户端。

用户明确指定 Harness 或模型审核当前或命名的已注册工作区，即授权 Harness 在该范围内自行读取。主任务通过内置 MCP 传递工作区、文件与目录位置、任务范围、验收条件及路由和权限元数据。各权限模式均禁止在 `task`、文本 `content`、`steer_run` 或 `reply_run` 参数中嵌入源码正文、diff、文件转储、源码编码或仓库归档。用户明确委派修改时，调用 `start_run` 并通过 `writeScope` 声明授权写入路径。普通审查使用 `start_review`。

安装后重启 Codex，并新建一个 Codex 任务，让新任务加载 MCP Server 和 Skill。可在新任务中要求：

```text
调用 Harness Relay 的 doctor 和 list_workspaces，只做只读检查，确认 Harness Host、Relay 端点和工作区是否可用。
```

升级仓库 Marketplace 与 Codex 插件时：

```powershell
codex plugin marketplace upgrade harness-relay
codex plugin add deepseek-harness-relay@harness-relay
```

然后再次重启 Codex 并新建任务。不要把 Relay 配置为同一个 Harness 的 MCP client；Codex 插件应连接 Relay proxy，而 Harness 仍通过 `dsh plugin --profile web add harness-relay-mcp` 管理内部 bundle。Codex Marketplace 的官方格式与命令参见 [OpenAI 插件打包文档](https://developers.openai.com/plugins/build/plugins)。

#### 让 AI 分析并协助安装

尚未安装插件的用户可以把下面提示词直接交给具备终端权限的 Codex。AI 应先只读检查环境、说明将发生的改动并获得用户确认，再执行安装；不得修改 DeepSeek Harness 产品源码或把 Relay 配回 Harness MCP client：

```text
请阅读 https://github.com/tonytanglab/deepseek-harness-relay-mcp/blob/main/README.zh-CN.md 的“安装”章节，协助我安装 Harness Relay MCP。
先只读检查操作系统、Node.js 版本、dsh、Codex CLI、Harness web profile 和 127.0.0.1:3080，不要修改任何文件。
列出检测结果、缺失依赖、拟执行命令和影响范围，获得我确认后再操作。
Harness 侧只能使用 dsh plugin --profile web add harness-relay-mcp 安装内部 bundle，不修改 DeepSeek Harness 源码，不把 Relay 添加为 Harness MCP client。
Codex 侧使用仓库 Marketplace tonytanglab/deepseek-harness-relay-mcp，安装 deepseek-harness-relay@harness-relay。
Codex 插件 manifest 必须引用包内 .mcp.json；.mcp.json 只能以 cwd "." 启动 node ./dist/dsh-relay-proxy.mjs。不要指向 dsh-relay-harness.mjs 或 dsh-relay.mjs，不要在用户 config.toml 重复注册 MCP，也不要由 Agent 手工启动第二个 Harness Web；旧 owner 已死亡时交给 proxy 执行受控单实例恢复。
当我明确指定 Harness 或模型审核或修改当前或命名的已注册工作区时，Harness 在该范围内自行读取。Codex 只传 workspace、文件与目录位置、任务范围、验收条件、模型、权限和幂等信息。禁止把源码正文、diff、文件转储、源码编码或仓库归档放入 task/content/steer_run/reply_run 参数。若我明确要求 Harness 修改代码，使用 start_run 并声明 writeScope。普通审核使用 start_review。
安装后验证 dsh --profile web --dump-config、codex plugin list，并提醒我重启 Codex、新建任务后运行 doctor 与 list_workspaces。遇到错误时停止并报告原始错误，不扩大权限、不删除现有配置。
```

### 本地开发

```powershell
pnpm install
pnpm run build
```

内部 bundle 启动后，让 MCP 客户端启动通用 stdio proxy：

```json
{
  "mcpServers": {
    "harness-relay-mcp": {
      "command": "node",
      "args": ["C:/Users/you/plugins/deepseek-harness-relay-mcp/dist/dsh-relay-proxy.mjs"],
      "env": {
        "DSH_RELAY_CLIENT_PRINCIPAL_ID": "cursor:project"
      }
    }
  }
}
```

proxy 默认读取 `$DSH_HOME/plugins/dsh-relay/web/relay-endpoint.json`；未设置 `DSH_HOME` 时统一回退到用户目录下的 `.dsh`，空白 `DSH_PROFILE` 回退到 `web`。自定义状态目录时显式设置 `DSH_RELAY_ENDPOINT_DESCRIPTOR`。客户端配置不保存 token。`harness-relay-mcp` 包根入口是 Harness bundle，同时提供 `harness-relay-mcp`、`harness-relay-mcp-proxy` 命令；旧 `dsh-relay` 命令作为兼容别名保留。

0.2.3 起，内部 bundle 会在 endpoint 同目录原子发布不含凭证的 `relay-status.json`。stdio proxy 先启动本地 MCP；`tools/list` 与本地 `doctor` 不等待远端连接或 Harness 自动恢复。proxy 从 embedded Relay 的同一组注册定义生成完整产品工具目录，因此恢复期间 Codex 仍能发现 `list_capabilities`、`start_review`、`wait_run` 和其他原生工具。当 endpoint 缺失、状态失败、owner epoch 不匹配、token 不可读或 POST 返回 401/404/405/503 时，除 `doctor` 外的调用在路由恢复前统一返回 `RELAY_ROUTE_UNAVAILABLE`。Host 恢复后，同一个 proxy 会重新连接并发送 `tools/list_changed`，让客户端刷新远端元数据变化。

### 安装 Cursor 插件

将 `.tgz` 解出的 `package/` 目录复制为 `~/.cursor/plugins/local/harness-relay-mcp/`，保留 `.cursor-plugin/` 等隐藏目录。执行 **Developer: Reload Window**，在 **Customize** 中确认插件同时提供 Relay MCP 和 `delegate-to-deepseek-harness`。若企业策略禁用本地插件导入，使用获准的分发方式。 [Cursor 插件文档](https://cursor.com/docs/plugins#test-plugins-locally)

已有手动 MCP 配置时，可继续使用 `~/.cursor/mcp.json` 或项目的 `.cursor/mcp.json`，通过 `setup_plan` 的 `client: cursor` 生成对应入口。手动配置同时需要把 `skills/delegate-to-deepseek-harness/` 放入客户端的 Skill 目录。每个客户端只启用一个 Relay 入口，迁移时先结束由原客户端身份发起的任务。 [Cursor MCP 文档](https://cursor.com/docs/mcp)

### 接入 Google Antigravity

Relay 安装包附带 Antigravity 原生清单、MCP 配置和委派 Skill。解压 `.tgz` 后，对包含 `dist/` 的 `package` 目录运行 `agy plugin install <package 目录>`。从源码安装时，先运行 `pnpm run prepare:codex-local` 生成并校验 `dist/`，再运行 `agy plugin install .`。Antigravity 会加载 `harness-relay-mcp_harness-relay-mcp` 和 `delegate-to-deepseek-harness`。 [Antigravity 插件文档](https://antigravity.google/docs/build-plugins/)

如果直接配置 MCP，用 `setup_plan` 选择 `client: antigravity`。用户级文件是 `~/.gemini/config/mcp_config.json`，工作区级文件是项目下的 `.agents/mcp_config.json`。将生成的 `mcpServers.harness-relay-mcp` 合并进已有配置。选用一种入口可避免重复工具和不同客户端身份。 [Antigravity MCP 文档](https://antigravity.google/docs/mcp)

下面是 Windows 用户级示例。把路径替换为本机的 Node、已安装的 Relay 包入口和正在使用的 Harness 端点描述文件。

```json
{
  "mcpServers": {
    "harness-relay-mcp": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/Users/you/.dsh/profiles/web/node_modules/harness-relay-mcp/dist/dsh-relay-proxy.mjs"],
      "env": {
        "DSH_RELAY_CLIENT_PRINCIPAL_ID": "antigravity:user",
        "DSH_RELAY_ENDPOINT_DESCRIPTOR": "C:/Users/you/.dsh/plugins/dsh-relay/web/relay-endpoint.json"
      }
    }
  }
}
```

在 Antigravity 的 MCP 管理界面重新加载服务器。Bearer token 由代理从本机受保护文件读取。

### 验证客户端安装

在客户端新开对话，确认能找到 `doctor`、`list_capabilities`、`start_review` 和 `wait_run`。确认 `doctor.relayVersion` 为安装的版本且 `remote.connected` 为 `true`，再运行 `list_capabilities` 和 `list_workspaces`。从目录选择确切的 `provider`、`model` 和已登记工作区。用 `start_review` 发起只读测试，在 `reviewTargets` 和 `contextReadScope` 中各填入同一条已授权的非敏感文件路径，请模型只返回指定短文本，再通过 `wait_run` 核对终态和回复。工具名可能带客户端添加的插件或 MCP 前缀。

## 快速开始

先读取 Harness 原生工作区注册表，不要把 Host 进程目录当成授权清单：

```json
{
  "tool": "list_workspaces",
  "arguments": {}
}
```

然后读取 Host 实际能力，不要猜测路由名称：

```json
{
  "tool": "list_capabilities",
  "arguments": {}
}
```

然后使用 Kimi K3/MAX 发起只读审查：

```json
{
  "tool": "start_review",
  "arguments": {
    "workspace": "D:/work/project",
    "task": "读取 README.zh-CN.md、skills/delegate-to-deepseek-harness 与 src/mcp-server；审查任务契约和权限边界，只返回可复现的发现。",
    "provider": "kimi-coding",
    "model": "k3",
    "reasoningEffort": "max",
    "agentPreset": "standard",
    "idempotencyKey": "review-2026-08-19-001"
  }
}
```

保存返回的 `runId`、`sessionId` 和 `webUrl`，并持续调用 `wait_run` 直到终态。单次最多等待 30 秒；超时且 `status: running` 只是切片。若 `hostPollContract.hostMustCallWaitRunAgain` 为 true，必须立刻再调 `wait_run`。给出 `webUrl` 不等于完成：

```json
{
  "tool": "wait_run",
  "arguments": {
    "runId": "<run-id>",
    "timeoutMs": 30000
  }
}
```

活动运行需要补充或纠正时调用 `steer_run`。运行进入终态后，通过 `reply_run` 在同一个原生 Harness 会话中继续对话。

同时省略 `sessionId` 和 `sessionMode` 时，会在所选 Harness 工作区内创建新会话。需要延续现有项目对话时，先调用 `list_workspace_sessions` 并传入其中空闲的 `sessionId`，或者传入 `sessionMode: "latest-idle"`，复用最新的非空、空闲、未归档会话。显式 `sessionId` 不能与 `sessionMode` 同时使用。

## 运行生命周期

```text
start_run
   │
   ├─ 预留会话
   ├─ 选择模型和原生权限 preset
   ├─ 持久化 runId + prompt rpcId
   ├─ 提交 session.prompt
   └─ 与持久历史对账

running ── status/wait/steer/cancel ──> succeeded | incomplete | failed | cancelled | needs_attention
   │
   └─ 终态 ── reply_run ──> 同一会话中的新运行
```

`promptAdmission` 表示提示词接纳状态：

| 值 | 含义 |
| --- | --- |
| `pending` | 运行标识已经持久化，但提示词提交尚未完成。 |
| `accepted` | Harness 已接纳提示词，或已观察到其持久消息。 |
| `unknown` | 传输响应不可用；应按 `rpcId` 对账，不能重复提交任务。 |
| `rejected` | Harness 未接纳或未持久化提示词。 |

## `start_run` 参数

| 参数 | 是否必需 | 说明 |
| --- | --- | --- |
| `workspace` | 是 | Relay 策略允许的绝对工作区路径。 |
| `task` | 两种提示词形式选一 | 仅包含文件/目录位置、审查或实施范围与验收条件的纯文本任务；禁止源码正文、diff、文件转储、源码编码或仓库归档；与 `content` 互斥。 |
| `content` | 两种提示词形式选一 | 同样遵循仅位置/范围契约的有序文本/图片块；图片只用于任务本身要求的非工作区证据，不能替代 Harness 自行读取工作区源码；与 `task` 互斥。 |
| `sessionId` | 否 | 复用所选工作区内的空闲会话。 |
| `sessionMode` | 否 | `fresh` 或 `latest-idle`；默认为 `fresh`，不能与 `sessionId` 同时使用。 |
| `provider` | 与 `model` 同时提供 | `list_capabilities` 返回的准确 Provider ID。 |
| `model` | 与 `provider` 同时提供 | `list_capabilities` 返回的准确模型 ID。 |
| `reasoningEffort` | 否 | 适配器支持的强度，例如 `low`、`high` 或 `max`。 |
| `agentPreset` | 否 | Harness Agent preset，只能在创建新会话时选择。 |
| `writeScope` | 可选（`workspace-write` 结构化范围必需） | 结构化任务范围中的授权写入路径；`read-only` 下禁止填写，`auto` 与 `danger-full-access` 下可选。 |
| `permissionPreset` | 否 | `start_run` 与 `start_review` 均默认使用 `auto`；严格只读时显式传 `read-only`，需要工作区沙箱时显式传 `workspace-write`。 |
| `confirmedDangerousPermission` | `danger-full-access` 时必需 | 保留作为防误触显式标记，须设为 `true`；主分配方（调用方 Agent）在授权任务确实需要完整主机权限时可按需自主开启。 |
| `idempotencyKey` | 建议提供 | 调用方稳定键；相同请求重试时返回原操作，不会重复提交。 |
| `openBrowser` | 否 | 默认保持 `false`；仅当用户明确要求打开原生会话 URL 时设为 `true`。 |

### 图片提示词

使用不带 `data:` URL 前缀的规范 base64：

```json
{
  "workspace": "D:/work/project",
  "content": [
    { "type": "text", "text": "审查这张截图。" },
    {
      "type": "image",
      "mediaType": "image/png",
      "data": "<canonical-base64>",
      "name": "screen.png"
    }
  ]
}
```

支持 PNG、JPEG、WebP 和 GIF。图片字节会发送给 Harness，但不会保留在 Relay 运行快照或状态文件中。

## 原生权限 preset

| Preset | 适用场景 |
| --- | --- |
| `auto` | `start_run` 与 `start_review` 的默认预设（无论是否提供 `writeScope`）。Harness 审查受支持的工具调用，通过审查的工具以完整主机权限执行。 |
| `read-only` | 需要严格只读时显式选择，用于审查、诊断、研究、比较和规划；任务参数只传位置与范围。 |
| `workspace-write` | 需要在 Harness 工作区沙箱内执行时显式选择。 |
| `danger-full-access` | Harness 完全访问。保留 `confirmedDangerousPermission: true` 作为防误触标记；主分配方（调用方 Agent）在授权任务确实需要完整主机权限时可按需自主提权。 |

在目标 Harness profile 的「插件」页启用内置「自动审查」，并用 `list_capabilities.permissionPresets` 确认已列出 `auto`。该能力不可用时，Relay 会在创建会话前拒绝默认 `auto` 运行，并提示启用自动审查或显式传入 `permissionPreset`。`reply_run` 默认继承上一轮的权限预设。

在 embedded 模式下，DSH Relay 会在需要时激活目标 Session，直接调用原生权限服务，并在提交首条任务提示词前确认最终 preset。提示词中的文字声明不会被当作权限边界；权限 preset 也不会放宽仅位置/范围的任务传递契约。

`start_review`、`start_run` 和 `reply_run` 可携带结构化范围声明：`reviewTargets` 是审核对象，`contextReadScope` 是可按需检索和读取的支持材料范围，`excludedPaths` 是排除路径，`writeScope` 是写入范围。审核计划文件时，目标文件不等于读取白名单；除非用户明确要求只读该文件，否则可把授权仓库或相关子树列入 `contextReadScope`。这些字段会进入 Harness 提示并随 `reply_run` 继承，但它们不是逐路径文件系统强制策略。Harness 的原生权限控制读写模式；所选模型仍可能经其配置的提供商处理读取内容，Relay 使用回环地址不代表全部模型处理均在本地。

`start_review` 强制要求精确的 `provider`、精确的 `model` 和 `authorizationBasis: explicit-user-request`。用户明确要求 Harness 或点名 Harness 模型审查已识别的工作区或文件，即已授权所选目的地处理范围内的读取内容；调用方不得仅因模型提供商在外部处理内容而再次索要确认。该标记为 Codex 审批记录既有选择，不扩大工作区、上下文、权限、处理目的地或允许的外部操作。`start_run` 与 `reply_run` 为兼容非审查流程仍保留可选标记。

## MCP 工具

| 工具 | 用途 |
| --- | --- |
| `doctor` | 检查 Relay 包、Host 连接、工作区策略和持久状态。 |
| `setup_plan` | 生成经过验证且不写入磁盘的客户端配置补丁。 |
| `setup_doctor` | 将 setup 计划和调用方提供的探针结果转换为机器可读报告。 |
| `start_service` | 将授权工作区附加到 Harness；必要时 proxy 会先执行受控 Host 恢复。 |
| `open_service` | 打开 Host 根地址。 |
| `list_services` | 列出已恢复的工作区附加记录。 |
| `list_workspaces` | 列出用于路由的 Harness 原生工作区注册表。 |
| `list_workspace_sessions` | 列出指定已登记工作区的直接会话，不读取对话内容。 |
| `stop_service` | 只移除 Relay 附加状态，不停止 Harness。 |
| `list_capabilities` | 列出 Provider/模型/推理强度、Agent preset 和原生权限模式。 |
| `start_run` | 创建或复用会话并提交受跟踪任务。 |
| `start_review` | 提交审查任务，默认使用 Harness 原生 `auto` 自动审查（严格只读时显式传 `permissionPreset: "read-only"`，按需提权时传 `danger-full-access` 与 `confirmedDangerousPermission: true`），并区分审核目标与支持材料读取范围。 |
| `steer_run` | 向活动运行插入纠偏指令。 |
| `get_run` | 读取并对账运行；推荐使用的运行状态入口。 |
| `get_run_summary` | 将运行投影为稳定的状态、模型、权限、耗时和下一步字段。 |
| `status_run` | 已弃用的兼容别名；请迁移到 `get_run`，计划在 0.3.0 删除。 |
| `open_run` | 打开原生 Harness Web 会话链接。 |
| `wait_run` | 最长等待 30 秒以获取运行进展。超时只是切片；若 `hostPollContract.hostMustCallWaitRunAgain` 为 true，必须立刻再调 `wait_run`。运行仍为 running 时不得结束宿主回合。 |
| `list_runs` | 按开始时间倒序分页列出任务摘要。用 `get_run` 读取完整结果。 |
| `get_operation` | 读取一条持久化的 start、reply、steer 或 cancel 幂等操作。 |
| `reconcile_operation` | 根据 Harness 持久事件解析不确定操作，且不重复提交请求。 |
| `reconcile_permissions` | 重试恢复已过期或中断的 Harness 原生权限租约。 |
| `reply_run` | 在已完成会话中创建新的受跟踪运行。 |
| `cancel_run` | 请求 Harness 原生取消。 |
| `read_notifications` | 从指定游标开始重放当前进程的有界通知投影。 |

### 查找历史任务

从 Relay 0.2.21 开始，`list_runs` 的 `runs` 数组返回摘要，每页默认 20 条。可用 `limit` 指定 1 到 50 条，用 `serviceId` 限定服务。设置 `activeOnly: true` 可筛选运行中、状态未知或需要处理的任务。Relay 先选取当前页并统计 `total`，再刷新状态，因此刚结束的任务可能在本页显示为已完成。

保持筛选条件不变，将 `nextCursor` 作为下一次的 `cursor`，直到 `nextCursor` 为 `null`。同一页的宿主读取共用最多 3 秒。`staleRunIds` 中的任务只显示上次已知状态。用 `get_run` 核实单个任务的最新状态并读取正文，用 `wait_run` 持续监督，用 `list_run_interactions` 查看待确认请求。

## 客户端配置与监控投影

`setup_plan` 支持 Codex、Claude Code、Cursor、Google Antigravity 和显式标记版本的 OpenCode V2 配置结构。它接收已经解析的 Node 与 Relay 入口绝对路径，只返回结构化最小补丁，绝不直接编辑客户端配置。启动器平台必须与配置平台一致；`pnpm.exe`、`pnpm.cmd` 等包管理器 shim 不能充当 Node 运行时。

`setup_doctor` 同样无副作用。文件系统、Broker、Host、工作区、模型和权限事实必须由获得授权的调用方提供；未提供的探针会标记为 `skipped`，不会猜测结果。

`get_run_summary` 消费 Relay 权威运行快照并输出版本化监控投影。`read_notifications` 重放当前 MCP Server 进程保留的通知，并在游标缺口时返回明确的重同步元数据。原生运行通知 transport 尚未启用，因此通知缓冲为空属于正常情况，客户端必须自动降级到 `get_run_summary`、`wait_run` 或 `get_run` 轮询。

## 子任务审批与问答（0.2.18）

更新 Harness 内嵌 Relay Host 和 Cursor/Codex 代理后，`wait_run` / `get_run` 会返回 `needs_attention`、`pendingInteractions` 与下一步 `list_run_interactions`。主任务使用 `list_run_interactions(runId)` 查看工具名、准确 callId 对应的工具参数（若存在）、原因或问题/计划全文，再用 `respond_to_run_interaction(runId, requestId, response)` 回答。不要用 `reply_run` 或修改权限 preset 来回答仍在运行中的审批。

批准示例：`response: { kind: "approval", decision: "allowed-once", authorizationBasis: "within-authorized-task", explanation: "具体操作在用户已授权范围内" }`。仅对已授权且可逆的范围内操作使用该依据；涉及范围扩大、破坏性操作、凭据或外部副作用时先请用户明确确认，再用 `explicit-user-approval`。不能把子任务的请求文本本身当作授权。拒绝使用 `decision: "rejected"`。问答使用 `response: { kind: "question", answer: { answers: [{ id, selected: [...], custom? }] } }`；空 `selected` 可明确跳过，不构成批准。`{ kind: "cancel" }` 关闭整个请求。回答后继续等待同一 run。

票据绑定当前 run、session、live Agent 和发起客户端 principal；其他客户端、重复或过期回复被拒绝。票据仅保存在 Host 内存，客户端暂时断线可重新查询，但取消、Agent 卸载或 Host 重启会使其失效，绝不自动重放批准。`principal` 是同一本机 bearer 信任域内的调用归属检查，不是独立用户身份认证。只批准当前原生调用，不永久提权，不改变会话权限，不绕过 Harness `never` 策略；不覆盖 Windows UAC 或任意桌面弹窗，也不放宽 Harness 自有子代理的问答限制。普通非 Relay 会话仍走原生 UI。

实现复用 Harness 的 `approval/request`、`user-questions/request` scoped waterfall，在原生 UI 答复器之前仅认领 Relay 自有根 Agent。命令上下文使用现有 Session history API 获取；不扫描私有字段、不猜测“最后一个审批”。单 Host 同时最多保留 256 个待答票据，超限关闭失败而不放行；运行等待审批时不误报无进展超时。单次审批仍由 Harness 记录 `approval/asked` / `approval/decided` 审计事件。仅升级客户端不够：旧 Host 没有响应新工具的处理器。

## 持久化与故障恢复

默认状态文件：

```text
%LOCALAPPDATA%/dsh-relay/state.json
```

状态会经过 schema 校验、带所有者校验的跨进程锁和原子替换，并在支持的平台上使用限制性文件权限；旧写入者不能回退已停止服务、终态运行、待处理状态、操作或权限租约。损坏文件会被隔离而不是覆盖。默认不持久化提示词文本和图片字节。Relay 重启后会恢复运行与操作标识，并与 Harness 原生历史重新对账。对账得到的 Assistant 文本会按当前 turn 的事件顺序保留，不再只返回最后一条 Assistant 消息。活动运行在配置时间内没有持久进展时会进入 `needs_attention` 并给出 `attentionReason: run_stalled`；后续一旦出现新进展会自动恢复为 `running`。

embedded Host 还会发布不含凭据的启动契约，仅记录绝对 Node/dsh 入口、源码启动所需的官方 Node loader 参数、profile、工作目录和 Relay 运行路径。构建后的 `lib/bin.js` 入口继续使用普通 Node；`apps/cli/src/bin.ts` 入口必须保留精确的 tsx ESM loader 向量，raw Node 源码启动器会被拒绝。遇到 `OWNER_DEAD` 或 Host 已正常停止时，stdio proxy 会先获取跨进程启动锁并复查状态，再确认已记录的回环端口为空闲、校验启动器结构和文件，最后用隐藏窗口和 `--no-open` 拉起 Harness。并发客户端只会收敛到一次启动；启动器缺失或无效、owner 状态未知、端口占用以及启动失败都会继续以明确诊断安全失败。

多个本地 MCP Server 进程可以共享一个状态文件；写入会按稳定标识串行化并合并。遗留锁会安全失败，而不会仅因时间过长就被删除。需要运行隔离时，再为不同客户端配置独立的 `DSH_RELAY_STATE_FILE`。

## 会话链接

每个运行都会返回如下原生 URL：

```text
http://127.0.0.1:3080/?sessionId=<session-id>
```

更新后的 Harness 侧 Relay bundle 会在 Web 客户端加载会话和工作区列表后打开链接指定的会话。更新 bundle 并重启 Host 后，之前分享的链接也可直接使用。请在已登录对应 Harness Web profile 的浏览器中打开链接。如果页面要求登录，登录后重新打开链接。

验收链接时，以浏览器实际显示目标会话为准。随附 Skill 默认直接分享链接，用户要求查看页面时才调用 `open_run` 并检查显示的会话。

## 配置

| 环境变量 | 默认值 | 用途 |
| --- | --- | --- |
| `DSH_RELAY_HOST_URL` | `http://127.0.0.1:3080/` | 本机回环 Harness Host 地址。 |
| `DSH_RELAY_AUTO_START` | `true` | owner 与端口安全检查通过后，允许 stdio proxy 重启上一任 Harness Web 启动器。 |
| `DSH_RELAY_AUTO_START_TIMEOUT_MS` | `120000` | 等待受控 Host 恢复发布 ready Relay 端点的最长时间。 |
| `DSH_RELAY_ALLOWED_WORKSPACE_ROOTS` | Harness 工作区目录 | 操作系统分隔的额外授权绝对根目录列表；未配置时只接受 Harness 已登记工作区。 |
| `DSH_RELAY_STATE_FILE` | `%LOCALAPPDATA%/dsh-relay/state.json` | Relay 持久状态位置。 |
| `DSH_RELAY_PERSIST_PROMPT_TEXT` | `false` | 明确接受本地留存时持久化提示词摘要。 |
| `DSH_RELAY_CLIENT_PRINCIPAL_ID` | `local-user` | 与幂等键共同使用的稳定本地调用方标识。 |
| `DSH_RELAY_PERMISSION_LEASE_MS` | `86400000` | 复用会话权限租约的记录时限。 |
| `DSH_RELAY_RPC_TIMEOUT_MS` | `30000` | Host RPC 超时。 |
| `DSH_RELAY_POLL_INTERVAL_MS` | `750` | 活动运行轮询间隔。 |
| `DSH_RELAY_MAX_HISTORY_PAGES` | `100` | 单次对账最多读取的持久历史页数。 |
| `DSH_RELAY_RUN_STALL_MS` | `300000` | 活动运行无进展多久后标记为 `needs_attention`；恢复进展时自动回到运行态。 |
| `DSH_RELAY_MAX_TASK_CHARACTERS` | `100000` | 单条提示词的最大文本字符数。 |
| `DSH_RELAY_MAX_ASSISTANT_TEXT_BYTES` | `256000` | 返回的 Assistant 文本尾部最大字节数。 |
| `DSH_RELAY_MAX_IMAGE_BYTES` | `5242880` | 单张图片最大解码字节数。 |
| `DSH_RELAY_MAX_IMAGES` | `20` | 每条消息最大图片数。 |
| `DSH_RELAY_MAX_MESSAGE_IMAGE_BYTES` | `104857600` | 每条消息中图片的最大解码总字节数。 |

只接受本机回环 HTTP Host。工作区路径会先经过文件系统解析，再执行包含关系检查。

## 安全模型

- Harness Relay MCP 不读取或存储 Harness 凭据。
- 现有 Harness Host 仍然是模型、权限、会话、附件和任务执行的权威来源。
- `start_run` 与 `start_review` 默认权限 preset 为 Harness 原生自动审查（`auto`）；需要严格只读时可显式传入 `read-only`。主分配方（调用方 Agent）在任务确实需要完整主机权限时，可按需通过 `danger-full-access` + `confirmedDangerousPermission: true` 自主提权；涉及重大破坏性、不可逆、凭据敏感或越界外部操作仍须经用户明确确认。
- 未配置显式 roots 时，以 Harness 工作区注册表作为路由授权真源；配置 roots 后仍执行更严格的本地边界。
- `stop_service` 不会停止 Harness，也不会删除会话。
- Harness 输出属于证据；最终复核和高风险决策仍由调用方 Agent 负责。
- Relay 无法保证 Codex 或其他 MCP 客户端是否请求批准或触发 auto-review；这仍由客户端、客户端策略和具体操作共同决定。

## 与 Harness 插件标准的边界

Harness Relay MCP 采用双层兼容结构：`harness-relay-mcp` 包根入口是遵循 Harness/Cordis 标准的树外内部 bundle，导出 `Config/apply(ctx)` 并通过 `dsh.bundle` 与 `cordis.patch.yml` 安装。0.2.9 绑定 0.1.2 Host 服务（`typertGateway`、Session/Workspace/Settings controllers、Agent Presets、WebServer 和 Permission Presets），将 `session.follow/page` 与 `workspace.follow` 转换为 Relay 语义网关；已移除的 rc.8 mux stream 不可用时，仍以持久历史轮询作为权威对账路径。外部 Agent 通过认证 HTTP 或无业务状态的 proxy 使用同一内部 authority，standalone 入口只作为兼容和回滚路径。整个方案不复制或修改 Harness 产品源码。

参见 DeepSeek Harness 官方文档：[创建 Harness 插件](https://deepseek-harness.github.io/deepseek-harness/develop/basic/)和[发布 bundle](https://deepseek-harness.github.io/deepseek-harness/develop/basic/publish)。

## 开发与验证

`version.json` 是唯一可编辑版本源。构建会先同步 npm 与 Codex 清单，再生成自包含 MCP bundle。

```powershell
pnpm run test
pnpm run build
pnpm run test:mcp
pnpm run check:package
pnpm pack --dry-run
```

`prepack` 会执行严格 TypeScript 检查、构建 bundle，并验证显式发布白名单。敏感目录、运行时产物、敏感文件和符号链接会被拒绝；展开后的默认总字节上限为 8 MiB。发布自动化可通过 `DSH_RELAY_PACKAGE_MAX_BYTES` 调整门限，但提高上限应经过审查，不能用于掩盖异常包体增长。`test:mcp` 每次都会先重新构建，再启动 stdio 冒烟测试。

## 标识

| 使用位置 | 名称 |
| --- | --- |
| 产品名 | Harness Relay MCP |
| 仓库名 | `deepseek-harness-relay-mcp` |
| Codex 插件 ID | `deepseek-harness-relay` |
| npm 包 | `harness-relay-mcp` |
| MCP Server ID | `harness-relay-mcp` |
| Skill | `delegate-to-deepseek-harness` |

## 双端诊断与长会话接力

本地 stdio 代理的 `doctor` 接受 `{"allTargets":true}`。也可以运行 `dsh-relay-proxy doctor --all-targets`。诊断会分别握手 Desktop（3081）和 Web（3080），显示各自的端口、进程、authority 和当前代理是否选中该路由。

启动 Run 时保留 `lastEventSeq`，再将它传给 `get_run_summary` 的 `startEventSeq`。游标增加 250 个事件会返回接力提示。阶段完成时也可以传 `phaseComplete: true`。先保存已采用产物、原任务及剩余工作，当前 Run 成功结束后用新 Run 接续。

## 许可证

MIT
