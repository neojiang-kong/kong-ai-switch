# Changelog

## 0.2.23

### Features
- **Auto-update for the macOS app (Sparkle 2).** The app checks GitHub for a newer release on launch and every ~4 hours, shows a badge and an **Install…** banner in the panel when one exists, and has a **Check for Updates…** button with *Check automatically* / *Download automatically* checkboxes. An update downloads, is verified against an EdDSA signature, installs and relaunches without a manual download. Releases now publish `appcast.xml` next to `KongAISwitch-macOS.zip`; `macapp/make-release.sh` signs the zip and generates it, `macapp/scripts/verify-app.sh` checks a built bundle. `build-app.sh` now reads the version from `package.json`, derives a monotonic `CFBundleVersion` (X·10000+Y·100+Z), embeds and inside-out signs `Sparkle.framework`, and sets `SUFeedURL` / `SUPublicEDKey`. **The first updater-enabled version must still be installed manually**; older builds cannot self-update.

### Changes
- **Codex talks straight to Kong AI Gateway — no local proxy.** The local Responses SSE shim from 0.2.17 (`127.0.0.1:17832`) is removed. `use --agent codex` now writes `base_url = "<route>/v1"` so Codex calls `<route>/v1/responses` directly, and stops any old shim and deletes its `responses-shim.pid` / `responses-shim.json`. Codex needs Kong to stream `/v1/responses` as `text/event-stream` ending in `response.completed`; a data plane that buffers the reply as JSON makes Codex fail with "stream closed before response.completed". The Responses probe now checks `/v1/responses`.

## 0.2.22

### Features
- **Antigravity: Gemini-format models.** Antigravity now speaks `openai` and `gemini`, always straight to Kong AI Gateway with no local proxy. Gemini-only Kong models use Antigravity's native Gemini wire (`wireProtocol=genai`, `/v1beta/models/{model}:streamGenerateContent`); models that also serve openai keep the OpenAI Chat Completions wire. OpenAI-format pools must accept tools on Chat Completions — OpenAI reasoning models such as gpt-5.6-luna / gpt-6.2-sol reject tools + `reasoning_effort` there — so Gemini-format models are recommended for Antigravity. Gemini profiles show the native endpoint in `models --verbose`.

### Fixes
- **Antigravity CLI env when `agy` is invoked via PATH.** Shell functions do not wrap absolute-path or some tool invocations. Switch now also writes an executable PATH shim at `~/.kong-ai-switch/bin/agy` that always sources `antigravity-gateway.env`, and upgrades the managed `~/.zshrc` / `~/.bashrc` block to `export PATH="$HOME/.kong-ai-switch/bin:$PATH"` before sourcing `antigravity.sh`. Open a new terminal after upgrading. Prefer bare `agy` over `/Users/…/.local/bin/agy`.

## 0.2.21

### Fixes
- **Antigravity 401 against Kong key-auth.** Antigravity always sends `Authorization: Bearer <apiKey>`, but Kong key-auth expects `apikey` / `X-API-Key`. Switch now puts the consumer key in `gateway.customHeaders` and `AGY_LLM_GATEWAY_HEADERS`, with a placeholder bearer — same pattern as Claude Desktop.

### Features
- **Antigravity CLI wrapper + shell rc.** `use --agent antigravity` writes `~/.kong-ai-switch/antigravity.sh` (`agy()` loads the managed gateway env) and idempotently installs a managed source block into `~/.zshrc` when missing (and `~/.bashrc` only if that file already exists). Open a new terminal after the first install.

## 0.2.20

### Features
- **Antigravity (Google).** Detect `agy` or `Antigravity.app` (`com.google.antigravity`). Consumer `Gemini.app` is ignored. `use --agent antigravity` points desktop + CLI at Kong via enterprise gateway mode with OpenAI Chat Completions (`wireProtocol=openai`): writes `~/.antigravity/settings.json`, `~/.gemini/antigravity-cli/settings.json` (model only; strips `modelProvider`), and `~/.kong-ai-switch/antigravity-gateway.env`, and on macOS sets `AGY_LLM_GATEWAY_*` with `launchctl` so a Dock launch sees them. OpenAI-format Kong models only. Quit Antigravity completely and reopen (or `source …/antigravity-gateway.env && agy`).

## 0.2.19

### Features
- **Named profiles (Claude Code routing modes).** `kong-ai-switch profile list` and `profile use official` (alias `anthropic`) or `profile use <env>/<model>`. `official` clears Switch-owned gateway keys so Claude's own OAuth or subscription wins. A Kong profile re-runs `use`. `use` records the profile it applied. The active profile is `agents["claude-code"].activeProfile` in `~/.kong-ai-switch/state.json`. The `disconnect` and `clear` commands from 0.2.18 are removed; Official Claude is only a profile.
- **Menu bar.** With Claude Code selected, **Official Claude** is a radio next to the Kong models. The checkmark is the active profile.
- **kong-harnesses.** If that tool is installed, switching warns and continues. Both rewrite Claude Code settings; the last switch wins. This is not a Harnesses IdP or fleet.

## 0.2.18

### Features
- **Official Claude (disconnect).** `kong-ai-switch disconnect` (alias `clear`) clears Switch-owned Claude Code gateway keys, published `modelPicker`, and the attribution wrapper so Claude Code can use official Anthropic again. Menu bar: select Claude Code → **Official Claude**.

## 0.2.17

### Fixes
- **Codex end-to-end against Kong.** `use --agent codex` starts a local Responses SSE shim (`http://127.0.0.1:17832`) that converts buffered JSON `/responses` answers into the `text/event-stream` Codex requires (`response.completed`).
- **Deprecated Codex config key.** `disable_response_storage` is stripped on rewrite so Codex no longer warns about an unrecognized setting.
- **Clearer Codex empty/hidden UX.** Hidden-model copy points at Neo Demo / `/responses`-capable gateways instead of leaving users stuck on chat-only DPs.

## 0.2.16

### Fixes
- **Claude Code `/model` picker aliases.** Leftover `CUSTOM_*` / `DEFAULT_*` env keys that hid the published Kong `modelPicker` list are cleared when publishing or switching Claude Code.
- **Chat-only Codex gateways.** `use --agent codex` probes `/responses` and refuses data planes that only expose `/chat/completions`, so Codex does not 404 after a switch.

## 0.2.15

### Fixes
- **Codex `modelProviderNotConfigured`.** Orphan/`duplicate `[model_providers.kong]` tables in `~/.codex/config.toml` (often from an unmarked leftover plus a managed block) are stripped on every `use --agent codex`, so Codex can load the provider again.

## 0.2.14

### Features
- **Shared gateway API key.** `credential set-default` (app: **Default key…**) stores one key for every model in the environment. Per-model `credential set` still overrides it; `--clear-overrides` / **Overwrite per-model keys** replaces those overrides with the new default.

## 0.2.13

### Features
- **Publish Kong models into Claude Code `/model`.** `kong-ai-switch model-picker publish` (and the app’s **Publish /model** button when Claude Code is selected) writes a `modelPicker` lineup from synced anthropic-format models that share one data-plane URL. `show` / `clear` inspect or remove it. Requires Claude Code v2.1.242+.

## 0.2.12

### Fixes
- **Dual-format AI Models show for Claude Code and Codex.** Models that declare both `openai` and `anthropic` in Kong (e.g. Bedrock `claude-opus-5-5`) were cached and filtered as only the first format, so Claude Code hid them. Sync now keeps every declared format; the menu bar matches any overlapping format.
- Treat Kong capability `"*"` as generate so wildcard models remain switchable.
- Warn when Claude Code is pointed at OpenAI reasoning upstreams that reject tools + `reasoning_effort` on `/v1/chat/completions`.

## 0.2.11

### Features
- **Install detection.** `kong-ai-switch agents` (text and `--json`) reports `installed`, `foundAt`, and `switchable`. The CLI and menu bar look for each product's binary or app — Homebrew, `~/.local/bin`, nvm, fnm, Volta, asdf, directories already on `PATH`, and on macOS `/Applications` and `~/Applications` — and ignore config files this tool writes.
- Switchable agents stay Claude Code (`claude` or `~/.claude/local`), Claude Desktop (`Claude.app`), Codex (`codex`), GitHub Copilot (the `copilot` CLI), and Cursor Private Inference. Stock Cursor.app, the `cursor` command, and `cursor-agent` stay not installed: they do not read `CURSOR_LOCAL_AGENT_*`, and there is no separate public install path for the private build.
- **Hermes** and **OpenClaw** are shown when installed and are not switch targets. `use --agent hermes` or `openclaw` refuses and does not write their config. The menu keeps every known agent visible; uninstalled switchable rows say "not installed", and a detected-only row is not a model-list selection.

## 0.2.10

### Features
- **Cursor**, using Magpie's Cursor Private Inference method. `use --agent cursor` writes `CURSOR_LOCAL_AGENT_BASE_URL` and `CURSOR_LOCAL_AGENT_API_KEY` to `~/.kong-ai-switch/cursor-local.env` and, on macOS, sets them with `launchctl`. `~/.cursor` is left untouched. Quit Cursor Private Inference completely and open it again. The regular Cursor editor and Cursor CLI do not read these variables.

## 0.2.9

### Features
- **Cost attribution for Codex.** Kong reports Agent session, Agent request kind, Repository, Source control provider, Commit, Agent ID, Parent agent and Agent type from Codex itself, so only **Branch** (`ai-cost-scm-branch`) and **Project** (`ai-cost-project`) need headers, plus any custom headers.
- Static values go into the managed `[model_providers.kong]` block of `~/.codex/config.toml` as an inline `http_headers` table, merged after the key-auth credential (never dropped). **Branch: Auto from git** uses `env_http_headers = { ai-cost-scm-branch = "KONG_AI_SCM_BRANCH" }` and writes `~/.kong-ai-switch/codex-attribution.sh`, a sourceable `codex()` wrapper that sets the variable from `git branch --show-current` per launch. Rc files are never edited. Disabling removes only attribution entries.
- The app's **Attribution…** button now appears for Codex too. The panel follows the selected agent: its own "Sent by … automatically" list and only the fields that agent needs headers for. The hint-headers toggle is Claude Code only.

### CLI
- `attribution set|show|clear` take `--agent claude-code|codex` (default `claude-code`). For Codex, `--scm-provider`, `--repository` and `--hint-headers` are refused with an explanation. `use --agent codex` applies the stored Codex attribution, and `set`/`clear` re-apply immediately when Codex already points at that environment.
- `--json` keeps its existing fields (for the chosen agent) and adds `agent` plus an `agents` map with every agent's attribution.

### Changes
- Attribution is stored per agent within each environment (`attribution.claudeCode`, `attribution.codex`). The 0.2.7/0.2.8 single record is read as Claude Code's and migrated on the next save; `env export`/`env import` carry both shapes.
- Claude Code attribution output and behaviour are unchanged.

## 0.2.8

### Changes
- **Attribution grouped by the tags Kong reports** for Claude Code. The app's Attribution… panel now has three groups: **Sent by Claude Code automatically** (Agent session, Agent ID, Parent agent, Agent request kind, Agent type, with the gateway hint headers toggle and a warning that request kind and agent type are not sent when it is off), **From the headers you add** (Source control provider, Repository, Branch, each with its `ai-cost-scm-*` header and the Auto from git options), and **Additional headers** (`ai-cost-project` and custom headers).
- `attribution show` prints the same three groups. `--json` gains a `tags` object (`autoSent`, `fromHeaders`, `additional`); existing fields are unchanged.
- README "Cost attribution for Claude Code" lists the tags you get.

## 0.2.7

### Features
- **Claude Code cost attribution** — Kong AI cost-management headers (`ai-cost-project`, `ai-cost-scm-provider`, `ai-cost-scm-repository`, `ai-cost-scm-branch`, plus any custom `Name: value` headers) and `CLAUDE_CODE_GATEWAY_HINT_HEADERS=1`, stored per environment in `~/.kong-ai-switch/config.json` (and carried by `env export`/`env import`).
- **Attribution… panel in the macOS app** (footer, when Claude Code is selected): enable toggle, gateway hint headers toggle, project, SCM provider picker, repository/branch as a fixed value or **Auto from git**, editable extra headers, and a live preview of the header block and the `~/.zshrc` source line.
- Static headers are merged into `~/.claude/settings.json` `env.ANTHROPIC_CUSTOM_HEADERS` after the key-auth credential header, which is never dropped. Disabling removes only attribution lines and `CLAUDE_CODE_GATEWAY_HINT_HEADERS` (now an owned key).
- **Auto from git** writes `~/.kong-ai-switch/claude-attribution.sh`, a sourceable `claude()` wrapper that computes repository (`owner/repo`, from https/ssh/scp/Azure DevOps remotes) and branch at launch. Shell rc files are never edited; the source line is shown in the app and CLI output.
- **Kong app icon** — `KongAISwitch.app` now shows the Kong logomark in Finder and Launchpad (`macapp/Resources/AppIcon.icns`, regenerated with `macapp/scripts/make-icon.sh`).

### CLI
- New `attribution set|show|clear` (`--project`, `--scm-provider`, `--repository <owner/repo>|auto`, `--branch <name>|auto`, repeatable `--header 'Name: value'`, `--remove-header`, `--clear-headers`, `--hint-headers`, `--enabled`, `--json`). `use --agent claude-code` applies the stored attribution, and `set`/`clear` re-apply immediately when Claude Code already points at that environment.
- Flags accept `--name=value` (allows empty values and values starting with `--`).
- Header names are validated as HTTP tokens; values are trimmed and must be a single line.

## 0.2.6

### Features
- **Konnect region selection in the macOS app** — the token step of environment setup has a **Region** picker (Auto-detect, US, EU, AU, ME, IN, SG). Auto-detect searches every region as before; picking one runs discovery against that region only. The confirm/edit step also has a Region picker, preselected from the discovered gateway or the existing environment, and the choice is saved with the environment.
- Setup panel now uses the same 380pt width as the rest of the menu bar panel.

## 0.2.5

### Features
- **Claude Desktop writer options in the macOS app** — footer **Desktop…** opens settings for credential mode (Static JWT / Interactive OIDC), model discovery, trailing slash, label override, and OIDC fields (client id, scopes, redirect port, bearer token type, offline access, auth flow). Credential sheet shows the same mode picker. Prefs persist in UserDefaults; every Desktop switch forwards matching CLI flags. Interactive mode never writes `inferenceGatewayApiKey`.

### CLI
- `use` accepts `--desktop-credential-mode`, `--desktop-model-discovery`, `--desktop-trailing-slash`, `--desktop-label-override`, and OIDC field flags (`--oidc-scopes`, `--oidc-redirect-port`, `--oidc-bearer-token-type`, `--oidc-append-offline-access`, `--oidc-auth-flow`).

## 0.2.4

### Fixes
- **Claude Desktop OIDC** with a signed-in token now writes a **static** gateway profile (`inferenceGatewayApiKey` + `modelDiscoveryEnabled: false`, no trailing slash) — the same shape as a working Desktop-exported config. Interactive OIDC is only written when no token is supplied. Mixing interactive + API key is still avoided.

## 0.2.3

### Fixes
- **Claude Desktop "Couldn't load configuration"** — the owned configLibrary profile id was not a valid UUID (14-character final segment). Claude Desktop logs `readConfig failed unknown config id` and the 3P settings page fails. Replaced with a real UUID and removes the legacy invalid entry on switch.

## 0.2.2

### Fixes
- **Claude Desktop 3P settings page** no longer breaks after a Kong AI Switch: interactive OIDC profiles no longer also write `inferenceGatewayApiKey` (mixed modes make Configure Third-Party Inference fail to load).
- Entra (Microsoft) OIDC uses the real Application (client) ID (`azp` / `--oidc-client-id` / `KONG_AI_OIDC_CLIENT_ID`), not the Keycloak-style `claude-desktop` string.

## 0.2.1

### Fixes
- **Claude Desktop** now writes `~/Library/Application Support/Claude-3p/configLibrary/` (third-party inference), not `~/.claude/settings.json`. Claude Code and Claude Desktop no longer share a file — select **Claude Desktop** in the app and switch again, then fully quit/reopen Claude Desktop.

## 0.2.0

### macOS app
- **Bundled CLI** inside `KongAISwitch.app` — download the zip, install Node.js 20+, and run. No manual CLI copy.
- Clearer setup errors when **Node.js** is missing vs when the CLI script is missing.
- Official **Kong electric-lime** logomark plus Claude / OpenAI / Anthropic / GitHub marks in the menu.
- **Sign in with browser** for OIDC (PKCE loopback, same pattern as Claude Desktop: `claude-desktop` → `http://127.0.0.1:53180/callback`).
- OIDC from the Key / Update flow uses **Switch** (one-shot token) instead of a disabled Save.
- Menu bar Kong mark sized for the status item; `.app` packaging fixes for resource + CLI layout.

### Distribution
- Pre-built `dist/KongAISwitch-macOS.zip` and GitHub Release assets.
- README screenshot of the menu panel.

### Hygiene
- Removed non-generic IdP / path fixtures from tests before sharing the repo publicly.

## 0.1.0

- Initial menu bar app + CLI for Kong AI Gateway model switching (Claude Code, Codex, Copilot).
- Environments, gateway picker, key-auth / OIDC credentials, Keychain storage for API keys.
