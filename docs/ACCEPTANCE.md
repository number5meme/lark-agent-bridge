# MVP live acceptance

Use an internal TEST topic group, consenting team members and read-only fixtures, not real project data or production bots. Use unique Bot names, register both owners in the group announcement, configure each instance separately and run doctor. Do not enter secrets in the group, Git repository, command history, or shared messages.

- [ ] Human A @ Bot B; verified bot-to-human reply in original topic.
- [ ] Bot A @ Bot B; actual platform mention triggers B (not a synthetic event).
- [ ] B reads only its permitted sample project and answers with evidence.
- [ ] B cannot confirm another question, @s its configured owner B.
- [ ] Wrong owner reply and unrelated messages do not resume.
- [ ] Owner answers the question without @ in topic; B resumes the same isolated session and replies to A's original request.
- [ ] A receives the final bot reply and can complete its pending request.
- [ ] Different topics in the same project group reuse its dedicated session; different project groups never share one. Replies return to the original topics.
- [ ] No turn appears in an existing development thread.
- [ ] Redelivered message ID does not execute again.
- [ ] Kill/restart while waiting for owner, verify pending survives and known-topic history reconciles a missed owner reply.
- [ ] Uncertain outbound result is not automatically sent again.
- [ ] Turn and handoff budget stops a looping test.
- [ ] Both apps' credentials and state remain untracked.

Record actual event, message and session IDs privately; report only pass/fail and relevant sanitized evidence. Until the above is completed, live integration is unverified.

- [ ] Run REST-only doctor while the Bot is online; no second WebSocket opens and subsequent Lark delivery still works.
- [ ] Simulate a network disconnect and verify reconnecting/disconnected status followed by ready when recovered.
- [ ] Verify a fresh runtime failure gives a fixed, non-sensitive failure reply and keeps the same worker session ID for later requests.
- [ ] Stop and start the Bot without re-entering the App Secret. If the selected Agent supports scheduling, optional schedules must be disabled by default.

## Current-topic text history

In a fresh topic, publish a non-sensitive rich-text root, add comments without mentioning the Bot (including a comment before the latest 40 and a long comment), then @ the Bot and ask for the exact unique test values from the root and early comments. Verify it answers in that topic; do not treat a response based only on the final mention as proof. No other topic should be read, and older attachment payloads must not be downloaded. Very long or partially visible topics must report incomplete context.


## Task-produced files and native Lark Docs

- In an authorized topic, request a new small Markdown file with a synthetic unique value. Verify the actual native attachment appears in the original topic, matches the local artifact and is not a path-only message.
- Request a short NEW Lark document using synthetic text; verify the actual returned URL opens for a member of that group, document content matches, public link access is closed and no outside group is granted access. Do not test with real confidential data.
- With upload or document authorization missing, confirm an unconfirmed-delivery notice and a local recovery copy; never treat the offline suite as actual tenant authorization. With both local switches off, no file upload or doc create API call is made.
