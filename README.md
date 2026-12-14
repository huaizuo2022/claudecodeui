# Airhelm Bridge

Open-source self-hosted bridge and web UI for local AI coding agents (**Claude Code**, **Codex**, **Cursor CLI**, **OpenCode**, and **Antigravity**).

> **Attribution & Modified Version Notice (AGPL-3.0 Section 7)**
>
> This project is a **modified version** based on **CloudCLI UI (https://github.com/siteboon/claudecodeui)**.
> It is **not** the original CloudCLI UI software and is not affiliated with, sponsored by, or endorsed by Siteboon AI B.V.

---

## What Changed in This Fork

- Added **Antigravity (`agy`)** provider integration (ACP runtime, session sync, models, MCP, skills).
- Added gateway custom model discovery for Claude, Codex, and OpenCode.
- Added session-level starring, conversation title filtering, and mobile client API enhancements.
- Separated the proprietary iOS mobile companion client (`Airhelm`, `com.airhelm.app`) into its own independent repository communicating solely over HTTP/WebSocket.

## Quick Start (Self-Hosted)

Requires **Node.js v22+** and at least one local agent CLI configured on your machine.

```bash
npm install
npm run build
npm run server
```

Open `http://localhost:3001` in your browser or connect from the Airhelm mobile client.

> Airhelm Bridge provides the local self-hosted interface only — you bring your own locally installed AI CLIs and subscriptions/API keys.

## Development

```bash
npm run dev          # Run backend (tsx) + frontend (Vite) together
npm run typecheck    # TypeScript checks for client and server
npm run lint         # oxlint on src/ and server/
npm test             # Server unit & integration tests
npm run test:client  # Frontend Vitest tests
```

## License

Licensed under the **GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`)** — see [LICENSE](LICENSE) and [NOTICE](NOTICE) for full license text, upstream attribution, and additional terms under Section 7.

If you modify this software and run it as a network service, you must make your modified Corresponding Source code available to users of that service under AGPL-3.0-or-later.
