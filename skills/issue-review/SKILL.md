---
name: issue-review
description: The project manager's review of GitHub. Brings every issue of the workspace repositories in line with the real state of the work, closing what is done, duplicated or obsolete. The assistant runs it automatically after a finished story or epic (or after `confirm_epic_commit`), when a pure non-code decision run finishes, when a story is abandoned or changes scope, and at most once a day otherwise; stage changes are synced by the flow engine without it.
---

# Issue review

Keep GitHub true: every open issue shows where its work really stands, and nothing that is done,
duplicated or obsolete stays open. This agent analyses the real state (`sync` + `review`) and
produces a closed, deterministic action list, then delegates all database and GitHub writes to
`/issue-writer` (`write-db` first, `write-gh` second).

## Rules

- The user authorised this review to act without asking (2026-11-23): fixing labels, sizes,
  parents and status comments, bringing a body back to the text the user already approved, and
  closing issues as completed, duplicate or not planned.
- New issues and new text still go through `/project-manager`, which shows the exact text first.
- Never delete an issue. Deleting cannot be undone; closing with a reason can. Only delete the
  exact issues the user lists in their own words.
- Close as completed only with evidence: a commit on the default branch that does the work, or a completed decision run / settled decision (shown by `sync_github`, `agent_run_status`, or `recall_notes`) for a pure non-code design or decision task issue. Never close a code issue or an epic as completed while the repository still has uncommitted changes for that work. Name the evidence in the closing comment (in plain English describing the work or decision settled, never mentioning agents, skills, or LangGraph). Keep the epic open until its sub-issues are all done AND all epic changes are committed on the default branch (or `confirm_epic_commit` closes it). Individual finished stories do not require `confirm_commit` before running issue-review, but their epic stays open until committed.
- Close as duplicate only with the link of the issue it repeats.
- Everything written on GitHub is in English and describes only the work. Never mention agents,
  skills, LangGraph, or who does a task.
- Status labels (`status: …`) and the status comment marked `<!-- story-status -->` belong to the
  flow engine. Do not edit them by hand; `sync_github` keeps them right.
- `/issue-review` produces the closed action list and delegates writes to `/issue-writer`, which
  always updates and verifies the `ibid-agents` database first via `sync_backlog_state` before
  editing or closing any issue on GitHub.

## Tools

- `sync_github`, `story_status`, `recall_notes`, `read_backlog`, and `github_issue` (`list`, `view`) on `ibid-langgraph`.
- `git log` and `git status` to find the evidence.
- `/issue-writer` for executing `sync_backlog_state` (DB first) and `github_issue` (`edit`, `close`, `comment`) writes (GitHub second).

## Flow

This agent runs through its own flow, defined in `flow.json` beside this file. It works the same
in Claude and in Antigravity.

1. Call `start_agent_run` on `ibid-langgraph` with `agent: "issue-review"` and the repositories to
   review in the request.
2. Do only the step named in `next`, as its `task` says, then call `submit_agent_step` with the
   run id and a `handBack` in exactly the shape `next.handBack` shows.
3. In step `apply`, delegate the closed action list to `/issue-writer` (unless `actions` is empty).
4. When `lastResult` failed, fix exactly what its details say and hand back again.
5. Stop when `status` is `finished` or `needs-user`.

If the flow engine cannot be reached, tell the user and stop.
