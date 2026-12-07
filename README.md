# Roche Limit

[![Tests](https://github.com/anna1001001/roche-limit-ai/actions/workflows/test.yml/badge.svg)](https://github.com/anna1001001/roche-limit-ai/actions/workflows/test.yml)

The story I’ve been writing with AI has reached three million Chinese characters. I built Roche Limit so it could remember what we said dozens of chapters ago, and so I could open a memory card and check our exact words.

**A local-first LLM application with a long-term memory architecture built for million-character conversations.**
洛希极限 · 搭载百万字级记忆架构的本地优先 LLM 应用

[简体中文](README.zh-CN.md) · [Architecture](#architecture) · [See the memory in action](#the-key-in-the-star-atlas) · [Run it](#run-roche) · [Why I built it](docs/DEVELOPER-LETTER.md)

Roche Limit is an app for companionship and long-form co-writing. It runs on your own machine, stores conversations and memories in SQLite, and connects to Claude, GPT or Gemini.

Long, personal conversations are a hard test for memory: every forgotten detail is noticed. Roche treats memory as data you can inspect, trace to its source and correct, rather than a hidden summary.

## Architecture

```
 Browser UI (public/)                    Local services (server/)
 ┌────────────────────┐   HTTP/HTTPS   ┌───────────────────────────────────────────┐
 │ Chat · Memory      │ ─────────────▶ │ Context assembly ── token budget, caching │
 │ Notes · Calls      │                │        │                                   │
 │ Settings (EN / 中文)│ ◀───────────── │ Retrieval: keyword (IDF) + dense (BGE-M3) │
 └────────────────────┘   streaming    │            + reranker + query expansion   │
                                       │        │                                   │
                                       │ Model routes: API · Claude Agent SDK CLI  │
                                       │        │       · gateway (no silent fallback)
                                       │ Tools (permission-scoped, MCP)             │
                                       │        │                                   │
                                       │ Memory curator ── evidence check ── review │
                                       │        │                                   │
                                       │ SQLite (WAL) · result spool · versions     │
                                       └───────────────────────────────────────────┘
```

### Memory you can trace

- **Evidence-bound cards.** The model proposes memory cards as structured output. Every card must quote a verbatim span from a source message; the server rejects quotes it cannot find.
- **Human in the loop.** Uncertain, conflicting, identity-level or imported memories go to a review queue instead of becoming active. The user can approve, edit, archive or restore cards and see each card's version history.
- **Source reconciliation.** Editing, deleting or regenerating a message invalidates the memories that depended on it.
- **Lifecycle.** Plans, agreements and current-scene state are tracked separately from fixed facts; routine details cool down over time without being lost.

### Retrieval

- **Hybrid search.** A segmented keyword ranker (IDF, title and alias boosts) is fused with dense retrieval (BGE-M3) by reciprocal-rank fusion.
- **Second pass.** A local cross-encoder reranker and a small query-expansion model confirm or rescue candidates under strict score margins.
- **Bounded and resilient.** Retrieval is time-boxed and falls back to keyword search if a worker fails. Injected memory has a fixed character budget; whole cards are skipped rather than truncated.
- **Evaluated.** An offline baseline (`scripts/memory-baseline.mjs`) replays synthetic development and holdout cases plus a budget-stress set through keyword retrieval and injection, and fails if a no-answer query surfaces a card or injected memory exceeds its budget.

### Models, tools and cost

- **Routes.** Official API, an existing Claude subscription via the Claude Agent SDK CLI, or a compatible gateway. A request stays on the route it started on; failures never silently switch to another paid route.
- **Sandboxed CLI.** The subscription route runs the CLI with no shell, file or hook access, limited to the MCP tools (and optional web search) allowed for that turn.
- **Permission-scoped tools.** Per-turn allow-lists and read-only modes for notes, anniversaries, album and memory tools. The camera takes at most one frame per turn and never during proactive messages.
- **Cost visibility.** Token budgeting, prompt caching, and usage and cost tracked per route.

### Voice and media

- **Live calls** with ElevenLabs TTS and Scribe STT, voice-activity detection and non-verbal audio tags. Users choose which lines from a call are saved to memory.
- **Video input** through change-detection frame sampling under a visual-token budget, with a separate transcript.

### Reliability and security

- Completed model results are spooled to disk and applied idempotently, so a crash never loses a paid response.
- Loopback-only by default; phone access on the same network uses pairing codes, CSRF protection, CSP, a host allow-list against DNS rebinding and login rate limiting.

## The key in the star atlas

![Roche in use: the home screen beside Mira and Orion's conversation at the Night Observatory.](docs/demo/observatory-en.png)

**Before they close the dome**, Mira tells Orion, "I tucked the brass key inside the blue star atlas." **When they return**, she asks where she left it. Orion answers, "The brass key is inside the blue star atlas."

Where did that answer come from? In **Memory**, select the story and find **Where we left the brass key**. The card points to the first turn. Choose **Sources and versions → Show original text** to read Mira's whole message.

<details>
<summary><strong>Open the memory card · read Mira's original words</strong></summary>

<img src="docs/demo/card.png" width="395" alt="Active memory card showing the original turn and a Sources and versions button.">

> Before we lock up the dome: I tucked the brass key inside the blue star atlas. The fog is rolling in.

<img src="docs/demo/source.png" width="525" alt="Roche's Memory sources dialog, showing the exact quotation, the expanded original message, and the link to its conversation.">

</details>

This fictional demo uses scripted dialogue and Roche's real storage, retrieval and source links. Run `node examples/observatory.mjs` to reproduce the lookup without a model key. [Explore the example](examples/observatory.mjs)

## Features

| Memory and story | Conversation | Interface |
| --- | --- | --- |
| Editable, versioned memory cards | Five persona slots plus a shared base persona | English and Chinese UI |
| Loose-ends tracker for open plot threads | Edit or regenerate any reply | Eleven colour palettes, light and dark |
| Save chosen lines from voice calls | Messenger view with quotes and stickers | Per-chat character counts |
| Per-story isolation across models | Notes, diary invitations and a photo album | Trash bins for chats, cards, notes and calls |
| Story statistics with source links | Time awareness and proactive messages, each optional | Phone access on your local network |

| Loose ends, traced to the line | Persona picker |
| --- | --- |
| [<img src="docs/demo/loose-ends-en.png" width="310" alt="The observatory's Open Threads list, expanded to the line where Orion promises to show Mira what the brass key opens.">](docs/demo/loose-ends-en.png) | [<img src="docs/demo/persona-en.png" width="310" alt="The in-chat picker shows Default and five named personas with individual avatars. Night shift is selected.">](docs/demo/persona-en.png) |

<details>
<summary>The same chat in both languages and palettes</summary>

| 中文 · Blossom Mist · Light | English · Glacier · Dark |
| --- | --- |
| [<img src="docs/demo/theme-chat-zh.png" width="310" alt="The Chinese interface in light Blossom Mist.">](docs/demo/theme-chat-zh.png) | [<img src="docs/demo/theme-chat-en.png" width="310" alt="The same lines in the English interface, dark Glacier theme.">](docs/demo/theme-chat-en.png) |

</details>

*Mira, Orion and the observatory are fictional. These screenshots are from Roche itself.*

## Personas

In **Settings → Relationship settings**, write a shared **Base Persona** and up to five named slots of up to 8,000 characters each: a character brief, a voice, or the script for a scene. Select a slot with the **♡** at the top of a chat; it applies from your next message. Each chat keeps its own selection.

## Run Roche

Install [Node.js 24 or newer](https://nodejs.org/en/download) and Git, then run:

```sh
git clone https://github.com/anna1001001/roche-limit-ai.git
cd roche-limit-ai
node server/start.mjs
```

Open **http://127.0.0.1:3210**. The core app works without an npm install. To start chatting, configure a model connection in **Settings → Model**. Press **Ctrl+C** to stop.

## Models and data

- **Connections.** Tools, account requirements and charges vary by connection. Voice, local translation and semantic search need additional setup.
- **Storage.** Roche creates a SQLite database in `data/` on first launch. Conversations, memories and attachments stay on your computer. Keep `data/` and `.env` private.
- **Remote inference.** A remote provider receives the active persona along with the messages, memories and attachments used for its request. The observatory demo runs entirely on your computer.

## Development

Roche has been developed in a private repository since September 2026 (200+ commits). This repository is its clean public release, so the history starts here.

Run `node --test "tests/*.test.mjs"` from the project root. Server code is in `server/`, the browser interface in `public/`, tests in `tests/`.

Roche is built in an agent-directed workflow: I write the spec and acceptance criteria, coding agents (Claude Code, Codex) implement, and every change is reviewed against tests and written hand-off audits.

[Open an issue](https://github.com/anna1001001/roche-limit-ai/issues) with steps to reproduce and a fictional example.

## License

MIT. Bundled libraries and fonts retain their [third-party licenses](public/vendor/).
