# Crown desktop

Tests are run on Linux and Windows.

## Approvals

In Plan mode, Connor proposes a plan card. The card has three buttons:

- **Reject**: opens a small optional reason field with Confirm and Cancel. Connor stays in Plan mode and nothing runs. The reason, if given, is sent as the next message: "The plan was rejected. Reason: ...". Without a reason the message is "The plan was rejected.". The card shows "Rejected".
- **Approve with comment**: opens an optional comment field with Approve and Cancel. On Approve, the session switches to Act mode. Connor gets "Plan approved. Comment: ... Go ahead." (or "Plan approved. Go ahead." with no comment). Every editor, apply_patch, run_commands, fetch_web_content and MCP call still asks for approval. The card shows "Approved".
- **Approve and switch to auto mode**: shows one extra confirmation with the real project folder path. On Confirm, the session switches to Act mode and auto mode turns on. The card shows "Approved (auto)".

Auto mode lasts for this session only. It is not saved to disk. It turns off on a new session, on app restart, when you switch back to Plan mode, and when you click **Turn off** on the "Auto" badge in the header.

While auto mode is on, it auto-approves only `editor` and `apply_patch` calls where every target path resolves inside the project folder after following `..`, symlinks or junctions. A multi-file patch is auto-approved only when every file is inside the project. `run_commands`, `fetch_web_content`, every MCP tool including GitHub, and any edit outside the project or with a path that cannot be resolved still shows an approval card.

Closing the window, losing the renderer connection, or switching to another session while a plan waits rejects that plan and runs nothing. Approving or rejecting never runs the plan by itself: Connor works in Act mode through the normal approval rules.

Run the checks from the repo root:

```sh
bun -F @crown/desktop typecheck
bunx biome check apps/crown-desktop
bun -F @crown/desktop test
```
