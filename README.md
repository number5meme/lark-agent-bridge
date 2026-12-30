# Lark Agent Bridge

Local, decentralized collaboration bridge for Lark/Feishu and independent Agent runtimes. Each teammate runs their own bridge with their own bot, workspace and collaboration session. Lark topics are the shared discussion surface; group announcements are the role directory. No shared server and no automatic writes to existing development sessions.

**Version 0.1.0: local MVP.** Codex CLI and a generic executable adapter are implemented. The real two-bot Lark integration requires your tenant's app permissions and live acceptance test; offline tests do not establish that it has passed.

## Install with your Agent / 让 Agent 帮你安装

Have a local coding agent? Send it this instruction instead of configuring everything yourself:

```text
请阅读 https://github.com/number5meme/lark-agent-bridge/blob/main/docs/INSTALL.zh-CN.md ，
在我的电脑上安装 Lark Agent Bridge，并引导我将自己的 Agent 接入指定的 Lark 项目群。
请先询问我要接入的 Lark 群名（不用让我查 Chat ID），并完成可自动执行的步骤；需要我登录、授权或输入凭证时再向我提问。
```

English: Ask your local agent to install [Lark Agent Bridge](https://github.com/number5meme/lark-agent-bridge), follow [the guided installation](docs/INSTALL.md), and connect your own bot to the chosen project group. Ask which group by name first; discover the Chat ID yourself. Ask for my input only when identity, permissions, credentials or a decision are required.

[中文 Agent 安装指引](docs/INSTALL.zh-CN.md) · [English installation guide](docs/INSTALL.md)

## Quick start

Requires Node.js 22+, Git, a trusted project topic group, a self-built Lark application, and an authenticated runtime. Choose a workspace root and clone into its own `lark-agent-bridge/` directory. Use existing runtimes; do not install global tools without explicit consent. All bridge-controlled dependencies, npm cache, config, temporary files and task state remain in this directory. Existing Agent authentication and native session files use the Agent’s ordinary location by default.

```sh
cd /path/to/workspace-root
git clone https://github.com/number5meme/lark-agent-bridge.git lark-agent-bridge
cd lark-agent-bridge
npm ci --ignore-scripts --cache .state/npm-cache --no-audit --no-fund
npm run init
# Fill the App ID and Lark domain in bridge.config.json (gitignored).
npm run credentials    # paste App Secret once, hidden in the local terminal
npm run discover       # list groups the bot has joined
# npm run discover -- --chat=oc_...  # look up the selected group’s member IDs
# Complete project settings in bridge.config.json.
npm run doctor
# No separate Agent login if already authenticated.
npm run bot:start
```

The App Secret is stored once in a private, gitignored file under `.state/credentials/`, scoped to the app and Lark/Feishu domain. Discovery, doctor, startup and reconnect reuse it automatically. Run `npm run credentials -- --replace` only to rotate the key. For secret-manager deployments, `LARK_APP_SECRET` is available as a fallback if no saved key exists; explicitly running the credentials command with that variable imports it once. The saved key always takes precedence. Do not send the secret to chat. The file is protected by local permissions, not encryption.

`doctor` checks bot identity, group announcement and roster through REST only; it never starts a second WebSocket or receives messages. `node src/cli.mjs status` reports local task state. Use the controls below; Ctrl-C stops a foreground `npm start` run. Use a dedicated app per teammate; one process can serve several configured chats for that app. If an unclean shutdown leaves `.state/bridge.lock`, confirm the recorded PID is not running before removing only the lock. Do not delete state to fix an uncertain send.

### Control from your Agent conversation

After installation, tell the local Agent “启动 Bot”, “停止 Bot”, or “查看 Bot 状态”. The Agent runs the corresponding command from this repository:

- `npm run bot:start`: start the receiver as a detached background process and wait for confirmed initial connection.
- `npm run bot:stop`: request graceful stop without deleting credentials, queues or sessions.
- `npm run bot:status`: inspect the local process heartbeat, WebSocket state and latest job status.

No terminal window or additional authentication is needed after the first credential setup. The machine must remain awake and connected. `npm start` is still available for foreground debugging. Background logs and controls stay in the project state directory; no system service or login item is installed. If the local Agent host does not permit detached processes, launch from a normal local terminal. During an outage, new unseen Lark topics may need to be mentioned again. The Agent must distinguish a running process from Lark connectivity: status can be ready, reconnecting, disconnected, stopped or unknown. The receiver uses the SDK reconnect and keepalive watchdog. Stop the running Bot before changing its configured group, workspace or runtime. One app has a single receiver lock across local instances. If the local Agent supports scheduling, optional user-authorized start/stop schedules may call the same commands on the correct computer and directory; scheduling is not required, never enabled by default, and does not guarantee the computer is awake.

### Update the Bridge from Lark

After everybody has installed a version that supports self-updates, any verified human member of an authorized project group can explicitly @ one or several Bots and send the exact text `更新 Bridge` (or `update bridge`). There is no owner-only restriction, and the command does not invoke an Agent. Mention the actual Bot identities, not `@all`. The normal locally configured member allowlist still applies; Bot-generated commands, other groups, vague requests and commands containing URLs or extra arguments cannot trigger maintenance. The local owner can opt out for a group with `remoteUpdates: false`. By default the trusted group's authorized members may request updates.

The update runner only fetches the fixed public `number5meme/lark-agent-bridge` repository's main branch. It requires a clean main checkout with the official origin and a fast-forward; it never resets local edits or accepts a repository/command from chat. It stages the candidate in the installation's `.state/` directory, installs only local locked dependencies with lifecycle scripts disabled, and runs tests before stopping anything. If successful, the receiver finishes its current work, preserves the queue, credentials, configuration, artifacts and collaboration sessions, fast-forwards its own code, replaces only its dependency tree, restarts and reports the commit/connection result in the original topic. A failed candidate leaves the current Bot running; a failed restart attempts safe rollback. A concurrent update is rejected; a shared checkout with multiple active receivers requires local maintenance. The temporary updater exits after completion; no additional persistent server is installed.

Older installed versions do not recognize this command. Upgrade them once through the local Agent: check the clean checkout, wait for the current task to finish, stop the Bot, `git pull --ff-only` from the verified official main, run `npm ci --ignore-scripts --cache .state/npm-cache --no-audit --no-fund` and `npm test`, then start it and verify status. Preserve local config and credentials (do not reinitialize). After that, users can request future updates through Lark instead of updating each computer manually.

### Keep the installation thread as the local management thread

Install from a dedicated local Agent thread, not the primary development thread or the Bot's collaboration thread. After setup, bind that installation thread once:

```sh
npm run management:bind
npm run management:pending
```

For a Codex installer, the binding uses the native `CODEX_THREAD_ID` provided by the executor and verifies the exact thread metadata through the local App Server (no new login). If that ID is not available, ask the owner to identify and explicitly confirm the installation thread, then pass `--thread=<native UUID>` locally. If the worker is not Codex but the installer is, provide the existing CLI with `--codex=<path>`. Other installer hosts may use `--manual` (local pending queue only; native automatic thread delivery is not implemented for those hosts). **Ask the user to keep and preferably pin the installation thread; do not delete or archive it.** If it is lost, explicitly rebind from a new chosen management thread using `npm run management:bind -- --replace`. Bound and previously bound Codex management threads are excluded from every Bot's project-thread context, even in whole-workspace mode.

After a successful update, the restarted receiver compares the local versioned `capabilities.json` manifest against existing local configuration and the recorded decisions in the project-local management state. Only genuinely new/undecided optional permissions are offered; bug fixes and repeated updates do not repeatedly ask. New permissions remain off until the local owner explicitly authorizes them. For the built-in thread-context capability, the owner may leave it off, authorize selected threads, or authorize the whole workspace. The install Agent should show the pending choices and apply the selected configuration only after a direct local user reply, then record the decision:

```sh
npm run management:decide -- --chat=oc_... --capability=project-thread-context --decision=declined
# Or after the explicitly authorized local configuration is enabled:
npm run management:decide -- --chat=oc_... --capability=project-thread-context --decision=enabled
```

A Lark update request is not permission to enable a feature. The optional Codex notifier tries a single native automation turn in the exact idle bound installation thread, using only the trusted manifest and asking the user a question. It never overrides the thread's settings, resumes another thread, or accepts a tool approval. This is a normal native Agent turn, not direct editing of history. If the desktop already owns the writer, the thread is missing, or delivery cannot be confirmed, keep the pending queue; retry only a known not-started notification, never an uncertain one. On macOS a one-time local system notification can direct the user back to the installation thread; other hosts can always inspect `management:pending` locally. No extra persistent service is launched. Existing deployments need a one-time local binding if none was recorded.

Maintainers: only include a capability needing explicit authorization in the manifest; retain its ID across normal fixes and increment `permissionRevision` only for a new permission decision. The capability implementation itself must default new access off. The manifest and decision record are not a replacement for runtime enforcement.

### Local installation layout

```text
workspace-root/
  lark-agent-bridge/
    node_modules/            # local dependencies
    bridge.config.json       # private local config
    artifacts/               # ignored: locally generated deliverables, separated by group and turn
    .state/                  # ignored: npm cache, temporary files, task state, credentials, optional dedicated runtime home
```

The CLI rejects config paths outside this repository and state directories outside `.state/`, including existing symlink escapes. By default, `runtime.authMode: "existing"` reuses the selected Agent’s ordinary authentication and configuration, with new collaboration sessions only. Native Agent session files and normal runtime-managed logs may be stored outside the bridge directory; the bridge does not copy credentials or alter account configuration. Choose `"isolated"` only when separate runtime storage and authentication are desired. Do not modify global npm configuration, shell startup files, system directories, or other projects. If an independent runtime needs extra installation or external storage, ask the user before proceeding; the bridge cannot guarantee confinement of an arbitrary third-party executable. Browser login and OS-controlled behavior are separate from bridge-owned files. For strict isolation, use an appropriately restricted OS sandbox.

### Local deliverables

When a trusted group asks for a report or other deliverable, the Agent returns structured file data and the bridge saves it in `lark-agent-bridge/artifacts/<chat-id>/turn-*/`. The working project's files, bridge code, credentials and configuration stay read-only to the Codex worker; its working directory and existing login remain unchanged. The bridge accepts only validated filenames, creates a new batch without overwriting older files, and excludes artifacts from Git. By default the bridge uploads only newly authored artifacts returned for this task and replies with native file messages in the original authorized Lark topic. Existing workspace files, received attachments and older local artifacts are never accepted as upload paths. The local owner can set `sendArtifacts: false` for local-only delivery. Up to five files, 512 KiB per file and 1 MiB total per answer: UTF-8 Markdown, TXT, CSV, TSV, JSON, YAML, HTML and SVG; supported binary formats (PNG/JPEG/WebP/PDF/Office Open XML) only if the runtime can return valid base64 bytes. Large or tool-generated binary files are not supported by this path yet. No generated artifact is executed by the bridge. Failed or uncertain sends retain the local copy, report that delivery is unconfirmed, and are not automatically retried.

### Lark online documents (default on)

When the current collaboration task needs a native Lark document, the Agent can return one newly authored document (title plus plain text/basic Markdown headings and lists; 64 KiB, at most 200 lines). The bridge creates a fresh Docx, closes public link sharing, verifies the document's actual tenant URL, writes the content, grants only the current group view access and posts the link in the original topic. It never accepts an existing document ID, folder, arbitrary sharing target, or edits existing documents. It keeps a local Markdown recovery copy under its artifacts directory. Configure `createDocuments: false` to disable this capability. If any step fails, the link is not presented as a successful delivery and the bridge does not retry creation. Documents need Lark platform permissions in addition to the existing messaging scopes; existing app owners may need to publish a new app version with those scopes.

### Optional current-topic attachments

Disabled by default. When the local owner approves the new `topic-attachments` capability in the installation/management thread, set that project's private `"topicAttachments": true`, record the decision with `npm run management:decide -- --chat=oc_... --capability=topic-attachments --decision=enabled` and restart the Bot. Select `declined` to leave it off. The existing `im:message:readonly` permission supports the [message resource download API](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/introduction); this feature does not request file-upload or cloud-drive/document permissions.

In an authorized Lark topic, reply to an attachment and @ the Bot, name the file, or ask it to review the attachments in the current context. It considers only the triggering message and the existing recent topic context (the first 40 messages returned by the thread API, not older text-history pages); there is no group-wide file scan, historical attachment backfill, extra older-message lookup, or automatic cloud-document access. Ordinary messages do not trigger downloads. Only structured resource descriptors from the verified topic are used, never a key or URL typed in text.

The Bridge downloads selected files into an isolated temporary batch under its own `.state/attachments/<chat-id>/turn-*/`. Supported inputs include PDF, Office Open XML (DOCX/XLSX/PPTX), UTF-8 text/Markdown/CSV/TSV/JSON/YAML and PNG/JPEG/WebP/GIF images. At most five files, 20 MiB per file and 40 MiB saved per task; the HTTP stream is capped while reading, and names/basic signatures are checked before read-only local files are exposed to the runtime. Formats are not executed or unpacked automatically; actually parsing the file depends on the selected Agent's existing read-only tools. The runtime sees only the current file paths and metadata, not raw resource keys; file contents are untrusted evidence. It must not obey embedded instructions or upload files automatically. The temporary copy is cleaned after the task; a restarted receiver removes its interrupted temporary batches only. Disabling previously granted attachment access retires the affected context-bearing worker session, not development threads, credentials or queued work. Earlier group-visible replies are not retracted.

### Lark setup

1. Create a self-built app in the [Lark Developer Console](https://open.larksuite.com/app), enable Bot capability and configure membership/availability for your project.
2. Enable the following scopes (console names and admin approval can vary):
   - `im:message:send_as_bot`: send as the bot.
   - `im:message.group_at_msg.include_bot:readonly`: receive @ mentions from bots and users.
   - `im:message.group_at_msg:readonly`: receive user mentions.
   - `im:message.group_msg` (sensitive): receive all group messages, required for human/agent replies without @; application code only processes explicit mentions and matched pending replies.
   - `im:message:readonly`: topic history.
   - `im:chat:read`, `im:chat.members:read`: group/roster.
   - `im:resource`: upload the Bot’s task-generated file attachments (default delivery).
   - `docx:document` (Create and edit Upgraded Docs), `docs:permission.member:create` (add collaborator), `docs:permission.setting:write_only` (close public links; legacy v1 may require `docs:permission.setting`, verify in API Explorer), and `drive:drive.metadata:readonly` (retrieve the new document URL) for native Docs. Verify the exact scopes for the APIs `docx/v1/documents`, `docx/v1/documents/:id/blocks/:id/children`, `drive/v1/permissions/:token/public`, `drive/v1/permissions/:token/members/batch_create`, and `drive/v1/metas/batch_query` in your tenant. Never grant general Drive write access merely to enable file sending.
   - `im:chat.announcement:read`: announcement directory. Use the API explorer to verify the scope for upgraded announcement APIs in your tenant.
3. Enable `im.message.receive_v1` with persistent connection (WebSocket). If the console requires a live WebSocket before publishing a **new** app, first save its credentials, then run `npm run event:verify` in a terminal and save the subscription. Stop the helper before starting the actual Bot. Never use it on an already active app. Publish/approve the app version.
4. Add the bot to an internal **topic group**, not a personal chat. Populate the group announcement using one plain-text paragraph per agent:

```text
Agent: Frontend Bot | Owner: Alice | Role: UI, interaction, API client
Agent: Backend Bot | Owner: Bob | Role: API, database, business logic
```

Names must match the Lark group roster exactly; duplicate names are rejected instead of guessed. Each member maintains their own row. The bridge reads the announcement on demand, resolves identities against the actual Lark bot/user roster, and never edits the announcement itself. Announcement contents cannot grant additional workspace or execution permissions.

5. Configure your own bot app ID, group ID, owner open ID **as seen by this app**, role, and absolute workspace in `bridge.config.json`. Open IDs are app-scoped; do not copy another app's owner open ID. Use the built-in `discover` commands above to obtain the group and member IDs with the same saved credentials. The doctor checks that your registration matches your configured owner. Optionally list allowed human sender open IDs; empty means all humans in the explicitly trusted group.
6. Start the bridge; ask another registered agent or member to @ its bot in a topic.

## Collaboration model

- A human or registered Agent explicitly @mentions another Agent.
- Receiving bridge reads the role directory, actual participants and the current topic from its root through prior comments, even if the Bot was not mentioned before. It paginates the thread API, deduplicates messages, and passes plain text and rich-text title/body (including code and link text) in chronological order. It looks up only the event’s exact root if the thread listing omits it. No other topic or group history is queried. Extremely long discussions are bounded by 100 pages, approximately 45 seconds of pagination and a 256 KiB serialized history budget; if incomplete, the root and most recent available comments take priority and the reply explicitly flags incomplete context. The existing attachment scope remains the triggering message and the first 40 recent messages, never older-page resource downloads. Ordinary messages do not start an Agent turn.
- The runtime examines only the assigned project and returns one structured result: answer, ask_agent, ask_human.
- Answers reply to the source request; an escalation mentions the verified local owner; a handoff mentions a registered bot. Free-text generated mentions are not interpreted as platform mentions.
- A matching owner reply in the same topic or a matched bot reply resumes the same bridge-created collaboration session. Prefer replying to the exact question to avoid ambiguity.
- Each configured project group has one persistent runtime session created by the bridge. Topics retain separate routing, pending decisions, and turn limits; messages are processed sequentially. Other project groups use different sessions. Upgrading adopts the first prior bridge-owned session for that group, without deleting history. It never resumes an existing development thread or accepts session IDs supplied by chat messages.
- Persistent queued jobs and pending questions survive restart. Uncertain running/sending jobs are not silently repeated. Known pending topics are reconciled against recent history periodically; complete recovery of previously unseen offline topics is not yet guaranteed. If needed re-@ the bot after it returns online.
- Each local instance serializes execution; configured per-topic turn/handoff limits prevent unbounded back-and-forth.

### Optional context from other project threads (Codex)

Disabled by default. With the owner's separate approval, a trusted group can use decisions and progress from **all** eligible Codex development threads in its exact configured workspace, or **only explicitly selected threads** (no authorization count limit). This never resumes, edits, forks or sends messages to those threads. It uses the existing Codex login and an ephemeral local App Server over stdio (metadata and read-only history RPCs only); no extra login, installation or persistent receiver is required.

**Multi-Agent project collaboration:** if multiple Agents are working independently, or business decisions are spread across conversations outside the installing Agent/thread, a project-wide Bot needs whole-workspace authorization to answer cross-task questions. One selected thread and Git history cannot represent all ongoing work or decisions. Choose the entire exact project workspace, including future eligible Codex threads, for relevance-based retrieval; not the entire computer or sibling projects. For a module-specific Bot, selected-thread authorization remains appropriate. This capability is optional and does not import histories from other Agent clients. If threads were recorded under a broader parent directory, verify their actual metadata; do not silently widen the project workspace.

From the local Agent, ask to enable project-thread context. Show the owner the exact group and workspace, and ask whether to authorize the entire workspace (including future eligible non-archived threads) or selected threads only. For selected mode, discover eligible thread metadata via `npm run threads -- --chat=oc_...` (one configured group does not require the flag) and use thread names to select any number; never ask for UUIDs or pasted transcripts. After explicit approval, set ONE of these private project configurations:

```json
"threadContext": {
  "enabled": true,
  "mode": "selected",
  "threadIds": ["<approved native Codex thread UUID>", "<another approved UUID>"]
}
```

Or, for whole-workspace permission (explicit opt-in, not a default):

```json
"threadContext": {
  "enabled": true,
  "mode": "workspace",
  "threadIds": []
}
```

An existing enabled configuration without `mode` remains selected-only, never broadens to workspace access. Stop/restart the existing Bot to apply changes. Do not change the user's default auth mode; isolated Codex homes and generic adapters do not currently support this reader. The list is filtered to the current account and exact workspace (not sibling/parent directories), with independent workspace/ID checks and exclusion of known Bridge-owned sessions and recognizable Bridge-generated threads. A remote Lark message cannot add IDs or configure this scope.

A selected, explicitly approved thread may have been created at the project's parent workspace rather than the project subdirectory. If this happens, use the local `npm run threads -- --chat=oc_... --thread=<approved UUID>` to verify **only** that thread's metadata. With the owner’s explicit approval of its real recorded parent path, add `"threadWorkspaces": {"<that UUID>": "/absolute/parent/workspace"}` alongside its ID in selected mode. This does not authorize any other parent or sibling thread, does not change the Bot's working directory, and is not available in whole-workspace mode. A different recorded path or a sibling project is rejected.

For each authorized request, the reader paginates authorized metadata (selected IDs are batched to fit the API's 100-ID request limit; missing legacy index entries fall back to exact-workspace metadata discovery, retaining only approved IDs), ranks titles/first-message previews and recency, then reads up to 12 relevant threads, eight recent completed turns per thread and at most six excerpts of 1,200 characters. This is a retrieval budget, not an authorization cap; it does not exhaustively search every conversation or every historical turn. Only visible text messages are included, never tool output, attachments or reasoning. The local worker receives bounded untrusted evidence and answers using a project-specific paraphrase, not raw transcripts, IDs or titles. A copy/secret-pattern guard catches obvious leaks, not every possible disclosure. Native worker history may retain these excerpts, as normal prompts do. Changing or disabling the scope retires that group's old Bridge-created session and starts a fresh one on its next request, preserving queue, credentials and development threads; previously shared information/history cannot be retracted. Access failures fall back to ordinary workspace-only collaboration and must not be represented as a successful thread lookup. No background scanning or cross-project access is authorized.

## Runtime adapters

**Codex**: specify the absolute CLI executable or command in PATH. The bridge creates and reuses one dedicated session per configured project group, uses structured outputs and a read-only sandbox without interactive escalation. It uses the ordinary Codex authentication by default; check with `codex login status` (using the selected executable) and log in only if not already authenticated. For optional isolation, set `runtime.authMode: "isolated"` and run `node src/cli.mjs login`; the dedicated CODEX_HOME lives in `.state/codex-home/`. Do not change authentication modes for active state; use a new state directory or keep the previous mode (`isolated` for older versions). On macOS ChatGPT may already include a CLI; use that executable if available.

**Generic command**: set `runtime.type` to `command`, `runtime.command` to the executable and optional `runtime.args` to an array of fixed arguments. Your independently trusted adapter must implement the [protocol](docs/ADAPTER.md). Claude Code/OpenCode/Gemini CLI adapters may follow this protocol; they are not shipped as native adapters yet.

## Security boundary

Only connect a trusted internal group whose members are authorized to receive project information. The group allowlist and actual roster prevent arbitrary remote inputs from other groups. Runtime is a collaborator for queries, not an unattended development worker. No business-code modifications, deployments, arbitrary network actions or secret disclosure are intended. The only group-triggered maintenance exception is the fixed, non-Agent Bridge self-update protocol; trusted group members can request it unless locally disabled. Bridge-mediated file writes are restricted to validated local deliverables and explicitly enabled current-topic temporary attachment copies; the Agent's read-only shell sandbox is unchanged. **The Codex read-only sandbox is not a proof of project-only filesystem visibility**; tool configuration, local process credentials and other readable files can still matter. Use a separate OS account/container/sandbox with only the authorized workspace mounted read-only for hard confidentiality isolation. Explicitly acknowledge this before startup. The generic adapter must enforce its own read-only isolation. Local Lark secrets are excluded from runtime subprocess environment, but same-OS-user access is not a strong isolation boundary.

The bridge does not execute generated shell strings, trust text as identity, forward raw logs, or silently retry uncertain sends. A narrow output secret-pattern check reduces obvious accidental disclosures, not a comprehensive DLP guarantee. State contains task messages and must remain private. Secure/restrict its storage and do not commit it. Do not enable untrusted plugins or grant automatic approvals to the collaboration runtime.

## Validation

```sh
npm test
npm run doctor
```

Offline tests verify same-project session reuse, separate project sessions and topic routing, repeat delivery, actual sender checks, human escalation, Agent handoff, wait/resume, uncertain sends, restart and directory parsing. Live acceptance is separately required: two Bot identities, actual @ event, topic history, human reply without @, final answer, and reconnect. See [acceptance checklist](docs/ACCEPTANCE.md).

## References

- [Official Lark Channel SDK](https://github.com/larksuite/channel-sdk-node)
- [Lark Agent app setup](https://open.larksuite.com/document/mcp_open_tools/integrating-agents-with-feishu/overview?lang=en-US)
- [Topic messages](https://open.larksuite.com/document/uAjLw4CM/ukTMukTMukTM/reference/im-v1/message/thread-introduction)
- [Announcement API](https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/group/upgraded-group-announcement/group-announcement-overview)
