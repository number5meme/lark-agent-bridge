# 让你的 Agent 安装 Lark Agent Bridge

把以下内容直接发给你电脑上的 Codex、Claude Code、OpenCode 或其他具有本地终端操作能力的 Agent：

> 请阅读 https://github.com/number5meme/lark-agent-bridge/blob/main/docs/INSTALL.zh-CN.md ，在我的电脑上安装 Lark Agent Bridge，并引导我将自己的 Agent 接入指定的 Lark 项目群。请完成可自动执行的步骤，需要我登录、授权或输入凭证时再向我提问。

目标是让每位成员在自己的电脑部署独立 Bridge 与协作会话，通过 Lark 群话题和其他 Agent 协作，不污染现有主工作线程。请在一个独立的本地安装对话中执行此安装，而不是主开发线程或 Bot 协作线程。本指南适用于当前 MVP：已有 Codex CLI 适配器和通用命令协议；Claude Code、OpenCode、Gemini CLI 等需要符合 [适配器协议](ADAPTER.md) 的实现。不能仅凭安装成功就声称已接通真实 Agent 或 Lark。

## 安装任务（供执行安装的 Agent）

### 1. 检查本机条件

- **先问用户：「你希望 Bot 加入哪个 Lark 协作群？请告诉我群名称。」** 已明确提供群名则不重复询问。只需要用户平时看到的群名，不要索要 Chat ID 或 Open ID。
- 确认用户选定的安装目录、项目工作区、负责领域和希望使用的现有 Agent；优先从当前工作环境辨认能确认的信息，不要擅自扩大工作区。
- 检查现有 Git、Node.js 22+、npm 和本地 Agent 运行环境。缺少必要软件时停止并请用户决定是否安装，不自动安装系统级或全局软件。
- 保留现有工作会话与配置。在用户明确选定的工作区根目录仅创建项目同名目录 `lark-agent-bridge/`，不在业务项目目录内部散落文件，也不修改其他工作区：
  ```sh
  cd /path/to/workspace-root
  git clone https://github.com/number5meme/lark-agent-bridge.git lark-agent-bridge
  cd lark-agent-bridge
  npm ci --ignore-scripts --cache .state/npm-cache --no-audit --no-fund
  npm test
  npm run init
  ```
- 如果目录或配置已存在，先检查当前状态，不覆盖凭证、会话或用户改动。安装失败时排查实际错误，不能以复制命令代替安装结果。
- **安装范围约束**：依赖仅安装到项目的 `node_modules/`；npm 缓存、测试临时文件、Bridge 日志和任务状态保存在项目内的 `.state/`，配置保存在 `bridge.config.json`；协作产物由 Bridge 保存到同一项目目录内的 `artifacts/<群 ID>/turn-*/`（按群、按任务隔离，不提交 Git）。协作线程依旧只读业务工作区，不能修改 Bridge 程序、配置和密钥；完成报告等产物后通过结构化结果交给 Bridge 保存，默认将本次任务新生成的产物作为原 Lark 话题的文件附件发送，不上传工作区原始文件、历史产物或收到的附件。默认也支持新建本次任务的 Lark 云文档（仅原群查看、关闭公开链接、不修改既有文档），发送真实文档链接并保留本机 Markdown 副本。两个能力可分别通过 sendArtifacts 和 createDocuments 设为 false 关闭；需按 README 配置平台接口权限，已有应用可能需要新增权限并重新发布应用版本。发送或共享失败时明确告知并保留本机副本，不自动重试。默认复用现有 Agent 的认证和配置，并在该 Agent 内创建独立协作会话；原生会话文件与运行时自己的日志仍按其正常路径存储。不得执行全局安装、修改 PATH、Shell 配置、系统设置、其他项目或系统启动项。除现有 Agent 的正常运行时文件外，若需要额外的外部存储或安装，先向用户说明并询问，不自行扩大范围。登录浏览器产生的浏览器数据由浏览器管理。

### 2. 配置自己的 Lark 应用机器人

打开 [Lark 开发者后台](https://open.larksuite.com/app)；飞书租户使用 [飞书开放平台](https://open.feishu.cn/app)。

- 如果用户已有目标 Bot，优先复用，不重复创建应用或重复授权。没有时才创建本人专用的企业自建应用，开启 Bot 能力。从开发者后台取得 App ID，填入配置，再让用户在本地终端执行下面的 `npm run credentials` 一次录入 App Secret；之后不要重复索要。
- 按 [README 的 Lark setup](../README.md#lark-setup) 配置最少所需权限，尤其是 `im:message.group_at_msg.include_bot:readonly`。接收群内所有消息的敏感权限用于捕获没有 @ 的待处理答复，Bridge 只处理指定群内的明确触发及匹配答复。须明确取得相应授权。
- 订阅 `im.message.receive_v1`，采用 WebSocket 长连接。如果新应用尚未发布且后台明确要求连接验证，先录入一次密钥，然后运行 `npm run event:verify`，在开发者后台保存订阅后按 Ctrl-C 停止该临时连接（最长 3 分钟）。已有正常运行的 Bot 不需要这一步。发布应用版本，并完成管理员审批（如租户要求）。
- 将机器人加入用户指定的可信项目话题群。需要登录、管理员审批、创建凭证或授权时，请用户完成对应步骤，不绕过验证，也不要把真实密钥发到 Agent 聊天里或群里。

### 3. 绑定本地协作环境

先在已 Git 忽略的 `bridge.config.json` 填写本人 App ID 和 Lark/飞书域名。随后在真实本地终端运行：

```sh
npm run credentials
```

如果上一阶段已录入，直接跳过。用户只需在隐藏输入提示中粘贴 **一次 App Secret**，无需把密钥发到 Agent 聊天里。凭证按应用和平台保存在 `.state/credentials/` 的私有文件内（不进入 Git），以后检查、身份和群 ID 查询、启动及重连均自动复用。已有凭证时直接跳过；已有明确提供的 `LARK_APP_SECRET` 环境变量时可通过同一命令一次导入。只有更换密钥才执行 `npm run credentials -- --replace`。

```sh
npm run discover
# Agent 根据用户提供的群名查找唯一匹配项，自动用其 Chat ID 替换示例：
npm run discover -- --chat=oc_...
```

群名未找到时，请用户先把 Bot 加入该群，然后重新查询；有同名群时请用户确认正确的群，不要猜测。Agent 自行获取并填写 Chat ID 和 Open ID，不要求用户手动查找。

将发现的 Chat ID、本人在该应用下的 Open ID、项目名称、真实工作区绝对路径及职责写入配置。Open ID 不得直接沿用另一应用的值。凭证与查询结果留在本地，不能打印或上传密钥。

选择运行时：

- 默认复用所选 Agent 已有认证（`runtime.authMode: "existing"`），不要求重新登录，不强制选择 Codex。
- Codex：设置 `runtime.type` 为 `codex`，填写已有 CLI 实际路径，检查该 CLI 的 `login status`；只有未登录才请用户认证。Bridge 为每个项目群固定一个协作会话，各 Lark 话题仍独立回复，不绑定已有主开发线程。升级时自动复用该群之前创建的第一个 Bridge 会话。
- 其他 Agent：设置 `runtime.type` 为 `command`，使用经过用户授权并符合 [协议](ADAPTER.md) 的适配器；没有适配器时报告缺口，不能假装已经兼容。
- 只有明确需要独立配置及凭证时，才设 `runtime.authMode: "isolated"`。Codex 此时通过 `node src/cli.mjs login` 认证项目内专用目录；旧版已有协作状态须保留原隔离模式或使用新的状态目录，不能混用会话。
- 仔细阅读 [安全边界](../README.md#security-boundary)。仅对可信群和授权项目启用读权限；严格隔离需专用账户或沙箱，只挂载授权工作区。由用户确认后才设 `acknowledgeReadScope` 为 true。

**可选：同工作区的其他 Codex 线程上下文。** 默认关闭，不强制设置。安装时先了解协作方式：如果多个 Agent 并行开发、业务讨论存在于部署 Bridge 的 Agent 之外的线程，或 Bot 负责整个项目的跨任务答疑，应明确建议授权「整个当前项目工作区」（包括未来新增的合资格非归档 Codex 线程）。只授权安装线程或单个开发线程无法覆盖其他 Agent 的决策、进度和依赖；代码及 commit log 也不能替代这些对话。完整授权只是检索范围，实际每次按当前 Lark 话题相关性读取有限的上下文，不整批导入会话、不读其他项目。若 Bot 只负责某个模块，可以选指定线程。该能力仍须用户在本地明确同意；对于不同客户端的 Agent，当前只读已有认证的 Codex 线程，不能承诺自动读取 Claude Code、OpenCode 等其他客户端历史。用户选择开启时，先说明可以向哪个指定可信群提供业务摘要，确认项目工作区，然后询问用户选择「整个工作区」（包含今后新增的同工作区非归档线程）或「指定线程」（数量不限）。指定模式运行 `npm run threads -- --chat=oc_...`（仅一个配置群时可省略参数）发现同工作区线程，以名称供用户选择，Agent 自行填写 UUID，不让用户查 ID 或粘贴聊天记录。仅在确认具体群与授权范围后，将项目的 `threadContext` 设为 `{"enabled":true,"mode":"workspace","threadIds":[]}` 或 `{"enabled":true,"mode":"selected","threadIds":["已授权线程 UUID","其他已授权 UUID"]}`，停止并重启 Bot 检查状态。旧版未填 mode 的配置仍为指定模式。按相关性检索，单次读取有上限，不等于遍历所有会话；严格限定真实配置的工作区。只读取相关的近期已完成对话，不接续、不修改主开发线程，不转发原始聊天记录、工具输出、附件或推理；普通协作仍保持只读。配置改变或关闭时会在下一次请求建立新的 Bridge 协作会话（旧历史不删除），凭证、群话题及待处理任务保留。无需新登录或常驻额外服务；当前仅支持复用已有认证的 Codex，其他运行时或隔离模式不假装支持。详细边界见 [README](../README.md#optional-context-from-other-project-threads-codex)。

若用户明确指定的项目讨论线程实际归属上级工作区（例如项目目录为 `workspace/Project` 而线程归属 `workspace`），不要扩大 Bot 的工作目录。通过 `npm run threads -- --chat=oc_... --thread=<已授权线程 UUID>` 读取该线程元数据，向用户确认它的实际父目录，在指定模式的 `threadContext.threadWorkspaces` 中添加 `{"该 UUID":"真实父工作区绝对路径"}`。仅放行这一条已授权线程，拒绝兄弟项目和其他上级工作区线程；不要把全工作区模式扩大到父目录。

### 4. 登记职责

在目标 Lark 群公告中添加本人的一行，名称须与群成员和机器人名称完全一致：

```text
Agent: Backend Bot | Owner: Alice | Role: API、数据库、业务逻辑
```

将示例名称与职责替换为本人的信息。保留其他人的条目，不覆盖整份群公告。

### 5. 绑定安装/管理线程

经用户同意，将当前独立安装线程绑定为后续更新的本地管理入口：

```sh
npm run management:bind
npm run management:pending
```

Codex 默认通过当前执行环境的 `CODEX_THREAD_ID` 获取原线程并验证元数据，不索要新登录；若缺少线程 ID，先由用户明确确认原安装线程，再在本地使用 `--thread=<原线程 UUID>`，不可猜测。如果安装 Agent 是 Codex 但 Bot worker 不是，可传入现有 CLI 的 `--codex=<路径>`；其他 Agent 可用 `--manual` 保留待确认事项（暂未实现其原生线程主动通知）。不要把业务主线程、已授权开发线程或 Bot 协作线程绑定为管理线程。

**安装成功后务必明确提示用户：请保留并置顶原安装/管理线程，不要删除或归档；后续更新与新能力授权会在这里处理。** 若用户确实更换管理线程，在新的独立线程经确认后运行 `npm run management:bind -- --replace`，不删除旧会话。

对 `management:pending` 中真正需要用户确认的新能力，向用户说明具体权限和可选范围。默认关闭；只在用户直接选择后修改本地对应配置，并用 `npm run management:decide -- --chat=oc_... --capability=project-thread-context --decision=enabled`（实际已启用后）或 `--decision=declined` 记录决定。群内 @Bot 更新代码不代表允许新权限。普通修复不询问，已决定的能力不重复询问。更新后 Codex 会尝试在原管理线程发起通知，忙碌/无法确认时保留待确认队列（macOS 可提示本地通知）；不改变原线程模型、沙箱或权限，不另外新建会话。管理线程不进入 Bot 可读的项目对话范围。原已有版本升级后尚未绑定的，仅需在原安装线程执行一次绑定。

**可选：读取当前话题相关附件。** 新增能力 `topic-attachments` 默认关闭，在原安装/管理线程询问本机用户是否启用。仅在用户确认后，将相应项目的 `topicAttachments` 设为 `true`，执行 `npm run management:decide -- --chat=oc_... --capability=topic-attachments --decision=enabled`，重启 Bot 并核验；不启用则记录 `declined`。已有消息只读权限可下载相关消息资源，不额外申请云盘或文档权限。用户在当前话题回复附件并 @Bot、点名附件或要求查看当前上下文的附件时，才按需在 Bridge 自己的 `.state/attachments/` 临时保存文件；不扫全群、不补抓历史附件、不打开云文档链接。支持 PDF、DOCX、XLSX、PPTX、UTF-8 文本与常见图片，单次最多 5 个、单个 20 MiB、总计 40 MiB，实际解析能力取决于 Agent 的只读工具。不执行文件内指令、宏或程序，不自动上传，任务结束清理临时文件。详见 [README](../README.md#optional-current-topic-attachments)。

### 6. 启动与确认

```sh
npm run doctor
npm run bot:start
# 检查任务状态：
node src/cli.mjs status
```

doctor 仅通过 REST 读取群公告、群成员和自身登记，不会抢占 Bot 的消息；随后确认 `bot:status` 为 ready。Bot 被 @ 后会按时间顺序读取当前话题的主正文及评论（含此前未 @Bot 的纯文本、富文本标题和正文），自动分页，不扫描其他话题。超长话题受分页、时间与 256 KiB 历史上下文预算保护，优先保留主话题和近期评论，并明确提示上下文不完整。附件仍仅按已授权的当前请求及最近 40 条消息范围处理，不扩大历史附件下载范围。无需新增权限。请用户在测试话题中 @ 机器人，验证它读取的是授权工作区、回复原话题，且没有污染主工作线程。若已有另一位同事的机器人，按 [真实双 Bot 验收表](ACCEPTANCE.md) 验证互相 @、人类介入及恢复。

安装完毕后，用户可以在本地 Agent 的对话里直接说“启动 Bot”“停止 Bot”“查看 Bot 状态”，Agent 从这个项目目录执行相应命令并核对结果：

- `npm run bot:start`：静默后台启动，等待首次连接成功；
- `npm run bot:stop`：正常停止，保留配置、密钥和协作会话；
- `npm run bot:status`：检查本机进程及心跳。

不再询问密钥，也不需要每次打开终端。初次安装对话可直接使用这些自然语言指令；新对话若未识别项目，请给它本仓库链接或已安装目录。Bot 停止后必须在本地 Agent 对话中启动，不能通过已离线的 Lark Bot 自己唤醒。机器须保持联网，默认不创建系统服务或开机启动项。

**群内自更新：** 安装支持新版自更新功能后，可信协作群内所有已授权的真实人类成员都可以在话题中 `@Bot 更新 Bridge`（可同时 @ 多个 Bot），无需各成员返回电脑逐个更新，也不要求是 Bot 主人。必须真实 @ 对应 Bot，指令正文仅为「更新 Bridge」/「更新 Bot」等固定指令；不接受任意 URL 或 Shell 命令。Bridge 仅从官方 GitHub main 拉取快进版本，在自己项目内预检依赖及测试，保留凭证、配置、产物和队列，完成当前任务后自动重启并回报结果。可在项目配置中设置 `remoteUpdates: false` 关闭；原有成员白名单仍生效。旧版 Bridge 需先通过本地 Agent 升级一次，保留本地配置和凭证，详见 [README](../README.md#update-the-bridge-from-lark)。

**可选：自动启停。** 如果当前 Agent 支持定时任务并能在届时访问这台电脑，可以在安装结束时顺带说明支持按工作时间自动启停；不强制、不反复提醒，默认不设置。仅当用户主动提出或接受时，确认工作日、启停时间、时区及目标电脑，由该 Agent 的定时任务在本项目目录调用 `npm run bot:start` / `npm run bot:stop`，检查返回状态；不额外创建系统级服务，不再索要密钥。电脑睡眠或离线时不保证按时执行。电脑离线期间未见过的话题可能需要重新 @，不要承诺全量补发。

最后报告安装路径、所选运行时、Lark 连接状态、离线/实际测试结果及需要用户处理的具体剩余步骤。不输出密钥，不把未验证的功能描述成已完成。
