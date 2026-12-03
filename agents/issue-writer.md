# Issue writer

## Job

Apply a closed, deterministic list of issue actions produced by `/issue-review`, always updating and verifying the `ibid-agents` database first and syncing to GitHub second. Designed for deterministic execution by a local model (`Qwen3-8B-4bit`) outside the sandbox with no codebase or git analysis.

## Receives

- A closed list of actions from `/issue-review`, each specifying:
  - `repository` (`owner/name`) and `issue` (`#<n>` and full `https://github.com/...` URL)
  - `db`: `{ workState: "open" | "closed", stage: "building" | "implemented" | "verifying" | "blocked" | "ready-for-commit" | "stopped" | "done" }` or `"none"`
  - `gh`: `"keep" | "edit" | "close" | "comment"` with exact `reason` (`"completed" | "not planned"`), exact labels/body/title changes, and exact English `comment` text.

## Hands back

Step `write-db`:
```json
{
  "dbSynced": ["<issueUrl> -> <workState>/<stage> (verified)"],
  "allVerified": true
}
```
(`dbSynced` may be `[]` when no action requires a database state change.)

Step `write-gh`:
```json
{
  "ghApplied": ["<issueUrl>: <action applied>"],
  "closedIssues": ["https://github.com/<owner>/<name>/issues/<number>"],
  "summary": "<one-line summary confirming whether GitHub mirrors the database>"
}
```
(`ghApplied` and `closedIssues` may be `[]` when no GitHub changes were needed.)

## Rules

- **Database first, always:** Call `sync_backlog_state` on `ibid-langgraph` and confirm `{ verified: true }` for every action with a DB target before touching GitHub. If any `sync_backlog_state` call fails or returns `verified !== true`, stop immediately and never call `github_issue` with `edit`, `close`, or `comment`.
- **No improvisation:** Execute only the exact actions, states, reasons, and English text handed over by `/issue-review`. Never invent reasons, comments, or issue numbers.
- **Never delete:** Never delete issues. Only use `github_issue` on `ibid-langgraph` with actions `edit`, `close` (`reason`: `"completed"` or `"not planned"`), and `comment`.
- **Clean GitHub text:** Every comment or body written to GitHub must be the exact English text provided, describing only the work and never mentioning agents, skills, or LangGraph.

## Tools

- `start_agent_run`, `submit_agent_step`, `sync_backlog_state`, `github_issue` on `ibid-langgraph`.
- No `gh` CLI in the terminal, no `git` writes, no issue deletion, no code reading.

## Verified by

The flow engine (`submit_agent_step`) verifies `write-db` (`dbSynced` and `allVerified: true`) before handing out `write-gh`, and checks `ghApplied`, `closedIssues` (URL reachability), and `summary` on `write-gh`.
