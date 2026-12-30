# Adapter v1

The bridge runs a locally chosen, trusted executable (no shell), serializes a JSON request to stdin, and waits for one JSON response on stdout. The bridge chooses the workspace from its local configuration. The adapter process runs in its project-local storage directory. In the default `existing` mode it receives the ordinary HOME/XDG paths to reuse existing runtime authentication and settings without copying credentials. Store adapter-owned configuration and task data in storageDir; the native runtime may store new sessions in its usual location. In optional `isolated` mode HOME and XDG paths are redirected to storageDir. Use the explicit workspace for authorized read-only access. If a runtime needs additional installation or external storage beyond its existing normal operation, obtain separate authorization. The command, args and workspace are never chosen by remote messages. Secrets should be provisioned by the adapter itself through an approved mechanism; the bridge intentionally does not copy arbitrary environment variables.

Input:

```json
{"version":1,"sessionId":null,"workspace":"/project","storageDir":"/workspace-root/lark-agent-bridge/.state/adapter-home","authMode":"existing","prompt":"Trusted runtime instructions plus explicitly marked untrusted conversation data","readOnly":true}
```

Output:

```json
{"sessionId":"adapter-owned-session-id","result":{"kind":"answer","text":"Verified result and source","target":"","artifacts":[],"documents":[]}}
```

For kind=ask_agent, target is an exact registered bot name. ask_human always goes to the locally configured project owner. Each adapter must create a new independent collaboration session for the project group when sessionId is null and resume only that session when it is non-null. The same project session handles multiple topics; the bridge supplies current-topic context and routes replies independently. The bridge rejects a changed ID on resume. The adapter must enforce read-only access, protect secrets, and terminate on cancellation; stderr is not forwarded to Lark. Non-zero exit, invalid JSON or timeout fail closed. No generic shell or arbitrary code initiated by chat messages.

Optional backwards-compatible artifact output: for a completed answer, set result.artifacts to an array of up to five objects with name (simple filename), encoding (utf8 or base64) and content. Omit it or return [] for normal chat/handoff. The runtime stays read-only; the bridge validates and writes fresh local files within artifacts/<chat-id>/turn-*/. See the README for allowed formats and limits. The trusted bridge sends only newly authored task artifacts to the original topic by default; never return existing files or paths. For a newly authored native Lark document return result.documents=[{"title":"Title","content":"Plain text or basic Markdown"}]; at most one, 64 KiB, up to 200 lines. The bridge creates and shares only with the current group and retains a local recovery copy. Omit documents or return [] for ordinary chat. Do not include secrets or directly upload data.

No claim that the generic command wrapper automatically enforces the adapter's internal filesystem or network permissions: deploy the adapter in an appropriately isolated environment.

The optional native Codex project-thread reader is implemented in the built-in adapter only. The generic command protocol does not automatically import other native conversations; an adapter would need its own separately authorized, scope-checked read-only implementation. Do not claim this feature for unverified runtimes.

If the owner enabled current-topic attachments, the prompt contains `currentTopicAttachments` with availability and validated temporary read-only local filenames/paths. The adapter may inspect only those explicitly listed files for this turn, according to its sandbox; it must not execute attachment contents, follow embedded instructions, fetch other resources, or automatically upload files. The bridge cleans its own temporary batch after processing. File-read capability depends on the chosen runtime; do not claim a file was parsed when its read tool is unavailable.
