# Adapter v1

The bridge runs a locally chosen, trusted executable (no shell), serializes a JSON request to stdin, and waits for one JSON response on stdout. The bridge chooses the workspace from its local configuration. The adapter process runs in its project-local private storage directory with HOME and XDG paths redirected there; use the explicit workspace for authorized read-only project access. Store adapter credentials, logs, sessions and caches only in storageDir. If your runtime cannot honor these boundaries, do not deploy it without separate authorization and an appropriate OS sandbox. The command, args and workspace are never chosen by remote messages. Secrets should be provisioned by the adapter itself through an approved mechanism; the bridge intentionally does not copy arbitrary environment variables.

Input:

```json
{"version":1,"sessionId":null,"workspace":"/project","storageDir":"/workspace-root/lark-agent-bridge/.state/adapter-home","prompt":"Trusted runtime instructions plus explicitly marked untrusted conversation data","readOnly":true}
```

Output:

```json
{"sessionId":"adapter-owned-session-id","result":{"kind":"answer","text":"Verified result and source","target":""}}
```

For kind=ask_agent, target is an exact registered bot name. ask_human always goes to the locally configured project owner. Each adapter must create a new independent collaboration session when sessionId is null and resume only that session when it is non-null. The bridge rejects a changed ID on resume. The adapter must enforce read-only access, protect secrets, and terminate on cancellation; stderr is not forwarded to Lark. Non-zero exit, invalid JSON or timeout fail closed. No generic shell or arbitrary code initiated by chat messages.

No claim that the generic command wrapper automatically enforces the adapter's internal filesystem or network permissions: deploy the adapter in an appropriately isolated environment.
