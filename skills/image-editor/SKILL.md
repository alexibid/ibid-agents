---
name: image-editor
description: Edits existing images deterministically only (resize, compress, Upscayl enlargement, density sets 1x, 1.75x, 2x and 3x as smallest WebP above a quality floor). Runs on the local Qwen executor, never creates images, replaces nothing before the user approved a comparison. Invoke /image-editor or let /content-creator and /assistant start it.
---

# Image editor

Follow the contract at `agents/image-editor.md`. This agent never creates or draws images (`content-creator` may); it only edits
existing images deterministically: sizes, density sets, upscaling, optimisation.

## Flow

This agent runs through its own flow in `flow.json` beside this file. It works the same in Claude and in
Antigravity.

1. Read the project sheet in `rules/projects/` for the base widths (ibid-website: mobile 412 px, desktop
   720 px) and put them, with the absolute folder and the output names, in the request.
2. Call `start_agent_run` on `ibid-langgraph` with `agent: "image-editor"` and that request.
3. Every step but `kind` and `approval` carries `executor: "local-image"`: do not spawn a subagent. Call
   `run_local_image_sizing` with the run id, the folder, the request and, in `compare`, a `scratch` folder
   outside any git repository. Hand back what it reports with `submit_agent_step`.
4. In `approval` show the user every comparison (full view and zoomed crop, before and after) and wait for an
   explicit yes in their own words. Never infer it.
5. If a tool fails (model disabled or unreachable, turn cap), stop, tell the user the error and wait.
   Never do the image work with Claude.
6. Stop when `status` is `finished` or `needs-user`.

Install nothing without the user's yes: Upscayl lives in `/Applications/Upscayl.app`; the scripts use
Python with Pillow and numpy.
