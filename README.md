# oh-my-codex

<img src="docs/img/1-default-window.png" alt="oh-my-codex tabs next to a code file and a Claude Code tab in the VS Code main editor window" width="100%">

**In the VS Code main editor.** Each Codex tab is its own session beside your files and your other tabs, such as Claude Code. A dot marks a busy one, and a new tab shows an "Open session history" button.

## Pain points with the official Codex extension

1. **A separate panel.** It lives in the sidebar, away from your files and your other editor tabs.
2. **Slow to open.** On a first cold start, the official panel takes several seconds before it is usable. oh-my-codex opens within a blink.

oh-my-codex fixes both: every chat is a tab in the main editor, and a new tab opens at once.

## Improvements

- **Multiple tabs on the VS Code main editor:** each is an independent session, and they run in parallel.
- **Fast:** a new tab opens at once, before Codex starts.
- **Session history list:** click "Open session history" for a searchable list of past chats.
- **Send text into the active run:** Enter sends your text straight into the running task. Ctrl/Cmd+Enter queues it for afterwards.

## Size

Measured on Linux x64: the official Codex extension 26.1215.40051 and oh-my-codex 0.1.19, as installed in VS Code.

| | Official Codex extension | oh-my-codex |
|---|---|---|
| Installed size | 1.3 GB, 18,377 files | 244 KB, 7 files |
| Bundled Codex binary and helpers | 362 MB (`codex` 300 MB, helper 57 MB, `rg` 5 MB) | none, it uses the `codex` you installed |
| Webview assets on disk | 808 MB | inside one 190 KB script |
| JavaScript loaded when the view opens | 720 KB in 13 files | 107 KB (plus 13 KB CSS) |

The JavaScript row counts the scripts the official view lists in its `index.html`. Lazily loaded chunks are not counted. These are sizes, not timings. The cold-start comparison above is the author's observation in everyday use, not a benchmark.

## Build and test

Use Node.js 20 or later and npm.

```sh
./build.sh                 # install dependencies, check types, bundle, run the tests, write oh-my-codex-<version>.vsix
./build.sh --skip-tests    # same, without the tests
```

`build.sh` is a wrapper around `npm ci --ignore-scripts` and `npm run package`. The package script checks TypeScript, builds the bundles, runs the tests and creates the VSIX.
The protocol targets Codex CLI 0.179.0. The tests use simulated app servers and require no credentials.

### One-line install

Clones the repository, builds and installs. Run it on the machine that owns the workspace (inside WSL or on the SSH host).

```sh
curl -fsSL https://raw.githubusercontent.com/dazzle60293/oh-my-codex/main/install.sh | bash
```

Or with `wget`: `wget -qO- https://raw.githubusercontent.com/dazzle60293/oh-my-codex/main/install.sh | bash`. Pass options after `bash -s --`, for example `| bash -s -- --update`.

## Screenshots

**Session history.** Click "Open session history": a list appears with a search box on top.

<img src="docs/img/1b-history-open.png" alt="Session history list with a search box" width="100%">

**In use.** Paste a screenshot, send, and change permissions while the task runs.

<img src="docs/img/demo.gif" alt="Demo: paste a screenshot, send, change permissions while the task runs" width="100%">

**Conversation.** Replies stream as Markdown. Commands and edits are collapsed.

<img src="docs/img/2-conversation.png" alt="Conversation" width="100%">

**Paste an image.** Ctrl+V a screenshot into the prompt. A thumbnail appears, × removes it.

<img src="docs/img/3-image-paste.png" alt="Pasted image" width="100%">

**Change settings while a task runs.** The running turn is untouched. The change applies from the next turn.

<img src="docs/img/5-permissions.png" alt="Permissions menu while a task is running" width="100%">

**Approvals.** Allow or decline a command without leaving the tab.

<img src="docs/img/4-approval.png" alt="Approval request" width="100%">

_Screenshots use made-up sample content._

## Install

One step: `./install.sh` gets the vsix, removes the older `local-dev.codex-sessions` build, installs the extension and checks it registered. Run it on the machine that owns the workspace (inside WSL or on the SSH host).

- **From a checkout:** it runs `build.sh`, then installs the result.
- **From anywhere else:** copy `install.sh` to the machine and run it. It clones the repository into `~/.local/share/oh-my-codex`, builds, and installs.
- **Options:** `--repo URL`, `--ref NAME`, `--dir DIR`, `--update` (pull the latest first), `--vsix FILE` (install a prebuilt file, no clone or build), `--rebuild`, `--keep-legacy`, `--dry-run`.

Manual steps:

1. Install the Codex CLI on the workspace host. Run `codex login` there.
2. In VS Code, open a trusted folder. For Remote SSH, connect to the host first.
3. Run **Extensions: Install from VSIX…** and select `oh-my-codex-<version>.vsix`.
4. Click the blue chat icon or run **oh-my-codex: New Codex Tab**.

Set `codexSessions.executable` in user or remote settings if the extension host cannot find `codex`. Use the absolute executable path and reload the window.

## Use

| Action | Control |
| --- | --- |
| Open a fresh tab | Ctrl+N (Cmd+N on macOS) inside a Codex tab, **+** in the header, or `/new` |
| Open a past chat | Header clock, `/history`, `/resume`, or **oh-my-codex: Open Session History** |
| See the full title | Hover over the chat heading. Editor tabs show up to 20 characters plus status markers. |
| Copy a response | Click the copy icon below a reply or plan to copy the original Markdown. |
| Bookmark a response | Click the bookmark below a reply. Click it again to remove the bookmark. |
| Find a saved response | Open the bookmark menu beside the history clock. Choose a reply to jump to it. |
| Rename a started session | Click its heading or use `/rename` |
| Toggle prompt focus inside a Codex tab | Alt+Y |
| Attach a pasted image | Paste (Ctrl+V / Cmd+V) a PNG, JPEG, GIF or WebP into the prompt. Up to 10 images, 20 MB each. Thumbnails show above the prompt, × removes one. Images are saved to the extension's storage on the workspace host and sent as local files; files older than 7 days are deleted at startup. |
| Refer to a file or selected lines | **+** in the prompt, `@`, `/attach`, or **Add to oh-my-codex** in an editor or Explorer |
| Check session usage | Prompt clock or `/status` |
| Insert a skill | `$` or `/skills` |
| Choose a slash command | Type or click `/`, filter, then use ↑ or ↓ and Enter or Tab. Escape dismisses the menu. |
| Send or insert a new line | Enter or Shift+Enter |
| Recall previous prompts | ↑ or ↓ from an empty prompt |
| Send text into the running task | Enter or the Send button while Codex works |
| Queue a separate follow-up | Ctrl+Enter (Cmd+Enter on macOS) while Codex works |
| Interrupt a turn | Stop, `/stop`, or Escape twice in the prompt |
| Choose permissions | Click the shield beside **Auto**. Use the mouse or ↑ ↓ and Enter. Escape cancels. |
| Choose Auto or Plan | Click the mode next to Send. Shift+Tab and `/plan` also switch modes. |

Enter immediately moves your message into the conversation and clears the prompt. **Sending** means Codex has yet to acknowledge it.
During startup, follow-ups go to the active turn as soon as Codex returns its ID. A running tool can delay the reply.
**Queued** messages start in order after the current turn succeeds. Use **Edit** to retrieve the last one.
If a send fails, the editor restores the unsent text alongside any new draft.

You can change the model, reasoning effort, Auto/Plan and permissions at any time, including while a task runs. A change made mid-turn leaves the running turn alone and applies from the next turn, including a queued message. Auto uses the tab’s selected permissions. Plan keeps files read-only and disables the shield until you return to Auto.

| Permission | Behavior |
| --- | --- |
| Ask for approval | Allow workspace edits. You review requests to go beyond the sandbox. |
| Approve for me (default) | Allow workspace edits. Codex routes eligible requests to an AI reviewer. |
| Full access | After confirmation, allow commands, network access and changes outside the workspace without approval prompts. |
| Ask before edits | Start read-only and route write requests to you for approval. |
| Read-only | Inspect files without write access or escalation requests. |

Full access applies only to the current chat in this tab. Entering Plan, restoring the tab or reopening a chat resets Full access to Ask for approval. Forks also start without Full access.

VS Code saves bookmark IDs and short previews in this workspace for each session. Reopen the session to see its bookmarks.
History shows one title per session for the current folder. Untitled sessions use the first line of the opening message.
In a Codex tab, the picker opens below the button. Use ↑ or ↓ and Enter to select a session, or Escape to dismiss.
Select **Load older sessions** for the next page.
The picker shows recent sessions from memory while it checks the Codex index. Use the refresh icon to scan session files for missing entries.
An open session regains focus. A closed session reuses the requesting tab only if it has no thread, draft or pending send.
Switching tabs keeps turns running. Closing a tab requests an interrupt. A window restart can restore transcripts and drafts, but does not preserve live processes.

## Commands

| Command | Action |
| --- | --- |
| `/model`, `/reasoning`, `/fast` | Select the model, reasoning effort or priority tier for this tab. The CLI configuration stays unchanged. |
| `/status`, `/mcp` | Check account and session usage or MCP server status. |
| `/ide` | Toggle open workspace paths and selected line numbers as context for subsequent turns. This starts off. |
| `/review` | Review local changes, compare against a branch or enter custom review instructions. |
| `/fork`, `/compact` | Branch the chat in another tab or compact its context. |
| `/goal` | Set, pause, resume or clear a goal. An active goal can start more turns. Stop also pauses it. |
| `/init` | Draft a request to create a missing AGENTS.md. Review it before sending. |
| `/unqueue`, `/help` | Move the last queued message into the prompt or show shortcuts. |

If a model is unavailable, check `/status` and select an offered model with `/model`. A new tab inherits the CLI settings.

## Runtime

Blank tabs load a bundled webview. The first action that needs Codex starts one local `codex app-server` per folder over stdio.
The extension ID is `dazzle60293.codex-sessions`. It differs from the earlier `local-dev.codex-sessions` build, so `install.sh` removes that older copy, and tabs and settings saved by it do not carry over.
New tabs start in Auto. The selection stays in the tab and leaves the CLI configuration unchanged. Managed Codex policies still apply.
Concurrent tabs share files. Use separate worktrees for overlapping edits.
The client supports command, file change and permission approvals, plus Plan mode questions. It reports unsupported server requests in the tab.
Use the CLI for sign-in, global model defaults and features outside this client.

## No warranty

oh-my-codex is provided as is, with no warranty and no guarantee of any kind, including that it works, is fast, is safe or is fit for any purpose. Use it at your own risk. See `LICENSE`. It is an independent project, unofficial and not affiliated with or endorsed by OpenAI. Codex is an OpenAI name.
