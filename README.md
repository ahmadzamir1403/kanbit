# Kanbit

A fast, local-first, dark-mode desktop Kanban workspace for managing GitHub Issues across multiple repositories, built with **Tauri v2 (Rust)**, **React 19**, **TypeScript**, and **Tailwind CSS v4**.

## Quick Install (Windows & macOS)

No coding tools or zip files needed:

1. Open the [latest release page](https://github.com/ahmadzamir1403/kanbit/releases/latest).
2. Under **Assets**, download the installer for your OS:
   - **Windows:** **`Kanbit_0.9.3_x64-setup.exe`** *(recommended — adds Start Menu & Desktop shortcuts automatically)*, or **`Kanbit-windows-x64.exe`** for a single-file portable app.
   - **macOS (Apple Silicon & Intel):** **`Kanbit_0.9.3_universal.dmg`** (drag `Kanbit.app` into **Applications**).
3. Double-click to install and launch.
   - *Windows SmartScreen ("Windows protected your PC"):* click **More info**, then **Run anyway**.
   - *macOS Gatekeeper (first launch):* open Terminal once and run `xattr -cr /Applications/Kanbit.app`, or go to **System Settings → Privacy & Security → Open Anyway**.
4. Click the **gear icon** (top-right) to sign in to your GitHub account.

### Automatic updates

Installed Windows and macOS builds (v0.6.1 and newer) check GitHub Releases automatically and offer a one-click **Update & restart** prompt. Users on v0.6.0 or earlier need to install the latest version once. Future updates appear inside the app.

The portable `Kanbit-windows-x64.exe` does not self-update. To receive automatic updates, install Kanbit with the setup exe, or replace the portable exe manually when a new release is published.

## Features

- **Local-first SQLite cache and outbox:** Reads come directly from a local SQLite database. Drag-and-drop column moves, pins, edits, and comments apply optimistically and sync to GitHub through a persistent outbox queue with automatic retry and rollback.
- **Dual sync modes:** Reflect board status directly to **GitHub Projects v2** (`Status` single-select field via GraphQL), repository **Labels** (`status:*` via REST), or **Hybrid** mode keeping both in sync.
- **Multi-repository Kanban workspace:** Organize issues across organizations and repositories in **Grouped by Repo** mode or **Flat Issue Cards** mode with sub-issue progress, linked Pull Request states, and remembered folder collapse state.
- **Today** brings together issues you created or were assigned, mentions, replies, pinned work and personal reminders. Its sidebar count stays consistent across board filters.
- **New issues** appear in a banner and on cards and repository groups. Open an issue or mark it seen to clear its badge.
- **Adaptive columns** give active work more space. Empty columns expand when you drag a card over them.
- **Pin and close** targets appear above the board during a drag. Closing an issue requires confirmation. Browse or reopen issues from the **Closed** drawer.
- **Themes & custom backgrounds:** Switch between **Obsidian**, **Cyberpunk**, and **Nature** themes or set a custom wallpaper for the Today view.
- **Mentions and transfers:** Type `@` in descriptions or comments to choose a person. Transfer an issue from the inspector, the card menu, the command palette, or by dragging it onto another repository group or a sidebar repository. Same-owner transfers move the issue itself; cross-owner moves create a copy, link both issues, and close the original after confirmation. On Windows, hold a card for 0.5 seconds until its outline turns cyan, then drag it outside Kanbit to paste its link. Quick drags stay inside the board. Copied and externally dragged links include a trailing space for the next link.
- **Right-hand issue inspector:** Edit titles, Markdown descriptions, and your own comments inline; switch status columns, update labels and assignees, review sub-issues and linked PRs, and see comments reload live after sync. Expand the inspector for a wider reading view.
- **Command palette (`Ctrl+K`):** Jump directly to any issue, filter by repository, switch themes, toggle display modes, or create a new issue from the keyboard.
- **Interactive product walkthrough:** Click **Demo** in the sidebar or append `?mode=showcase` to open the choreographed Stageshow walkthrough.
- **Automatic in-app updates:** Installed builds check GitHub Releases for newer versions and install them through a one-click **Update & restart** prompt, without visiting GitHub or manually downloading an installer.

## Tech Stack

- **Desktop shell and backend:** Tauri v2, Rust, `tokio`, `rusqlite` (bundled SQLite), `reqwest`, `keyring` (Windows Credential Manager)
- **Frontend:** React 19, TypeScript, Vite 6, Tailwind CSS v4, Zustand, `@dnd-kit/core`, `react-markdown`, `remark-gfm`, `lucide-react`

## Getting Started

### Prerequisites

- Node.js 20+ and npm (or pnpm)
- Rust toolchain (`rustup` / `cargo`) for Tauri desktop builds
- Optional: GitHub CLI (`gh`) for one-click token import

### Browser Preview (Mock Data Mode)

When run outside the Tauri desktop runtime, `src/lib/tauri.ts` automatically falls back to an interactive in-memory workspace seeded from `src/lib/mockData.ts`.

```bash
npm install
npm run dev
```

Open `http://localhost:1420` for the live Kanban workspace, or `http://localhost:1420/?mode=showcase` for the interactive product demo.

### Desktop App (Tauri v2)

```bash
npm install
npm run tauri dev
```

To build a release binary:

```bash
npm run tauri build
```

Release builds sign Tauri updater artifacts, so maintainers must provide the updater private key first:

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = "C:\Users\<you>\.tauri\kanbit-updater.key"
npm run tauri build
```

The key is stored in the repository's `TAURI_SIGNING_PRIVATE_KEY` GitHub Actions secret and is never committed. `npm run tauri dev` and the browser preview do not require it.

## Authentication

Kanbit saves tokens in the OS keyring (`Windows Credential Manager` on Windows, `Keychain` on macOS). Supported sign-in flows inside **Settings**:

1. **GitHub CLI import:** Install [GitHub CLI](https://cli.github.com/) and run `gh auth login` in a terminal if needed. Select **Import gh auth token** in Settings to keep the token off screen. To copy it manually, run `gh auth token`, paste the output into **GitHub token** and select **Save token**.
2. **Personal Access Token:** For a [fine-grained token](https://github.com/settings/personal-access-tokens/new), select the owner and repositories, allow Issues read/write and add organization Projects read/write if needed. For multiple owners or personal Projects, use a classic token with `repo`, `read:org` and, for Projects, `project`.
3. **GitHub OAuth Device Flow:** Authorize in the browser with an 8-character code.

## Project Layout

```text
kanbit/
├── src/
│   ├── lib/
│   │   ├── types.ts            # Shared TypeScript contracts matching Rust serde camelCase
│   │   ├── tauri.ts            # 17 Tauri IPC commands + 3 events with browser fallback
│   │   └── mockData.ts         # Multi-org dark workspace seed data
│   ├── store/
│   │   └── boardStore.ts       # Zustand state, optimistic actions, event subscriptions
│   ├── components/             # Sidebar, TopBar, PinnedBar, KanbanBoard, Inspector, Modals
│   └── stageshow/              # Interactive Stageshow product demo and ShowcaseView
└── src-tauri/                  # Rust backend (SQLite, auth keyring, GitHub GraphQL/REST, sync engine)
```
