# Sim for Dopame OS

## Upstream

- URL: https://github.com/simstudioai/sim
- Version: `v0.9.75`
- Licence: Apache-2.0, preserved in `LICENSE` and `NOTICE`

## Changes

The upstream source is not rewritten. The Dopame adapter packages the official production images and adds a thin local runtime:

- `server.js` starts the local runtime, exposes `/api/dopame/health`, and proxies application traffic.
- `src/runtime.js` extracts the bundled Sim application, realtime server, migration tool, Bun, Node.js, PostgreSQL with pgvector, and Redis into `ACDE_APP_DATA`.
- `src/services.js` starts PostgreSQL, Redis, database migrations, the Socket.IO realtime service, a deterministic local OpenAI-compatible model endpoint, and the Sim web application.
- `src/proxy.js` forwards requests, responses, cookies, redirects and streaming bodies. `/socket.io` is routed to the realtime service; all other traffic goes to Sim.
- The app origin is `http://acde.local`; authentication and trusted origins use the same origin.
- No upstream feature code was patched.

## Services

### Shipped

- Sim web, realtime and migrations `v0.9.75` from the official `ghcr.io/simstudioai/*` images.
- Bun `1.4.4` and Node.js `24.22.3` used by the official Sim runtime.
- PostgreSQL `17.12` with pgvector, listening on `127.0.0.1` at a PID-derived port.
- Redis `7.4.12`, listening on `127.0.0.1` at a PID-derived port.
- A local deterministic OpenAI-compatible endpoint used by Agent blocks, so the core workflow can run without an external API key.

### Installed on site

None. The app does not require an external database, cache, object store, LLM provider or account.

All mutable data is under `ACDE_APP_DATA`: PostgreSQL data, Redis data, uploaded files and per-installation secrets.

## Checking the core features

1. **Register and log in**
   - Open Sim, create an account with email and password, then log in.
   - Expected: the workspace landing page opens and the account remains signed in after reopening the app.
2. **Connect Trigger, Agent and Function blocks**
   - Create a workflow, add a Trigger, an Agent and a Function block, and connect them in order.
   - Configure the Agent to use the local `local-mock` model.
   - Expected: the canvas shows all three blocks and the connections.
3. **Run the workflow and inspect each step**
   - Run the workflow from the Trigger block and open the execution/log view.
   - Expected: Trigger, Agent and Function each show output; the Agent returns the deterministic local response.
4. **Edit the same canvas in two windows**
   - Open the same workflow in two app windows, edit in one window and watch the other.
   - Expected: block moves and edits appear in the second window without a manual reload.

## New features

- **Offline deterministic Agent model:** an OpenAI-compatible local endpoint lets the core Agent workflow run without a paid API key. To check it, run a workflow with the `local-mock` model and confirm the Agent output is `Local deterministic agent response.`
- **Dopame window integration:** the File menu can open a second Sim window or close the current window. Both windows share the same PostgreSQL-backed workflow and Socket.IO collaboration service.
- **Manager actions:** `list_workflows`, `create_workflow`, `run_workflow` and `open_workflow` are callable through `acde:actions`. `create_workflow` can place and connect Start, Agent and Function blocks automatically.

## Manager AI

- **Operable:** the upstream UI uses named form fields, buttons, links, dialogs and canvas controls. The gateway health state is exposed as text.
- **Callable:** the app declares four actions. `create_workflow` accepts `name`, optional `workspaceId` and `withStarterBlocks`; `run_workflow` returns per-block output; `open_workflow` opens the saved canvas in a new window.
- **Automated bridge check:** `bun run test:bridge` exercises workflow creation, starter-block wiring and streaming execution parsing without starting the full runtime.

## AI tools

- StepCode was used for code review, packaging, runtime validation and documentation.

## Build

```bash
bun install
acdev check --platform linux
acdev build
```

For a one-command local install after cloning, run `sh install.sh`.

The package targets Linux x86_64. Email delivery is not configured; account registration and login use the local database.
