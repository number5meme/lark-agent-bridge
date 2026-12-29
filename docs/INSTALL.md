# Install with your own Agent

Send this to a local coding agent with terminal access:

> Read https://github.com/number5meme/lark-agent-bridge/blob/main/docs/INSTALL.md, install Lark Agent Bridge on my computer, and help me connect my own agent to the selected Lark project group. Complete the steps you can do locally. Ask me only when authentication, permissions, credentials or a decision are required.

## Installation workflow for the Agent

1. First ask: **“Which Lark collaboration group should your Bot join? Please tell me the group name.”** Skip this question if the user has already named it. Do not ask for a Chat ID or Open ID. Confirm the intended installation directory, project workspace, role, Lark tenant, and existing Agent runtime. Reuse known context without assuming access to other projects. Check existing Git, Node.js 22+, npm and the local runtime. If prerequisites are missing, ask before installing any global/system software. Never overwrite existing bridge configuration or development sessions.
2. Install only into the repository-named directory at the root of the workspace chosen by the user:
   ```sh
   cd /path/to/workspace-root
   git clone https://github.com/number5meme/lark-agent-bridge.git lark-agent-bridge
   cd lark-agent-bridge
   npm ci --ignore-scripts --cache .state/npm-cache --no-audit --no-fund
   npm test
   npm run init
   ```
   If already installed, inspect the current version and local changes first. Keep dependencies in node_modules/, private configuration in bridge.config.json, and npm cache, test files, bridge logs and state in .state/. Existing Agent authentication and native session files remain in their ordinary location by default. Do not globally install tools, alter PATH/shell startup files, create system startup services or write into other projects. Do not install a separate Agent or create a new login by default; explain the normal runtime storage exception. Ask before any additional installation or external storage beyond the existing runtime. Browser login/OS behavior is separate from bridge-managed files.
3. Help the user create a personal self-built application bot in the [Lark Developer Console](https://open.larksuite.com/app) (or [Feishu](https://open.feishu.cn/app)). Follow the [required scopes and events](../README.md#lark-setup), including bot-to-bot mentions, group message receipt for pending replies, WebSocket subscription, publishing and any tenant approval. Group receipt is a sensitive scope: obtain authorization. Guide the user to add the Bot to the named trusted topic group before discovery. Do not bypass account, permission or credential approval.
4. Fill the app ID and Lark domain in the gitignored `bridge.config.json` first. Run `npm run credentials` in a real local terminal; the user pastes the App Secret once at the hidden prompt. If already saved, skip the prompt; if the secret is already available in an explicitly provided `LARK_APP_SECRET` environment variable, that command imports it. All later commands reuse the private project-local credential file. Run `npm run discover` to match the exact group name supplied by the user. If no match exists, ask the user to add the Bot to the group and repeat discovery; if multiple group names match, ask the user to disambiguate. Derive the Chat ID yourself, then run `npm run discover -- --chat=oc_...` to retrieve its member IDs. Fill chat ID, owner open ID as seen by that app, project name, absolute workspace and role. Never print, commit, message or upload real credentials; do not ask the user to paste the secret repeatedly or into an Agent chat. Rotate only with `npm run credentials -- --replace`. Only trusted group members authorized for that project may access its information. Read the [security boundary](../README.md#security-boundary); obtain the user's consent before setting acknowledgeReadScope=true. Use an isolated OS account/sandbox with only the permitted workspace mounted read-only when strict isolation is needed.
5. Use the runtime selected in step 1, without forcing Codex. By default set `runtime.authMode` to `existing` and reuse that runtime’s login. For Codex, set `runtime.type` to `codex` and the actual existing CLI executable; check its `login status` and request login only if not authenticated. Use one persistent bridge-created session per project group, with separate topic routing and pending decisions. Do not resume the existing development thread. For other runtimes, configure a trusted local executable implementing the [adapter protocol](ADAPTER.md); if unavailable, report the gap instead of claiming native support. Only if the user wants separately stored credentials and configuration, set `authMode` to `isolated`; Codex then uses `node src/cli.mjs login` with a dedicated home.
6. Add the user's own entry to the group announcement without changing others:
   ```text
   Agent: Backend Bot | Owner: Alice | Role: API, database, business logic
   ```
   Names must match the actual roster exactly.
7. Run `npm run doctor` and `npm run bot:start`. Verify the bot is connected and registered. Use `node src/cli.mjs status` to check status from another terminal. Have the user @ the bot in a test topic. With a second bot, follow the [live acceptance checklist](ACCEPTANCE.md). Do not claim the live integration passed just because the offline suite passed.
8. Report the install location, selected runtime, connection/test results and any remaining user steps. After onboarding, respond to explicit local user requests to start/stop/check the Bot with `npm run bot:start`, `npm run bot:stop`, and `npm run bot:status`; verify returned state. These commands reuse the saved credential; no repeated pasting. The detached receiver stays in the project directory, and does not create system startup services. Only configure at-login startup when explicitly requested; do not interfere with existing bots or workspaces. Previously unseen messages during offline periods may require re-mentioning.

中文版：[Agent 安装指引](INSTALL.zh-CN.md)
