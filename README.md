# kong-ai-switch

Switch Claude Code, Claude Desktop, Codex, Cursor Private Inference, and Antigravity between the models your **Kong AI Gateway 2.0** serves, using Kong as the source of truth for what you are allowed to use.

<table align="center">
  <tr>
    <td><img src="docs/images/menu-panel.png" alt="Kong AI Switch menu bar panel, with Attribution and the current agents" width="200" /></td>
    <td><img src="docs/images/attribution.png" alt="Cost attribution for Claude Code" width="200" /></td>
    <td><img src="docs/images/sso.png" alt="OIDC credential sheet with Sign in with browser" width="200" /></td>
  </tr>
  <tr>
    <td><img src="docs/images/idp.png" alt="IdP single sign-on page opened by browser login" width="200" /></td>
    <td><img src="docs/images/desktop.png" alt="Claude Desktop interactive OIDC settings" width="200" /></td>
    <td></td>
  </tr>
</table>

Inspired by [cc-switch](https://github.com/farion1231/cc-switch), which switches Claude Code between API vendors using a local list of providers. This tool replaces that local list with a live sync from Kong: the models you can switch to are the AI Models your platform team has published, with their policies, budgets and credentials already attached.

Built for engineers who work across several Konnect orgs. Your own org, a shared demo org, and each customer are named **environments**, so moving between them is one command rather than re-exporting shell variables.

```
$ kong-ai-switch env list
  ENVIRONMENT  REGION  PROXY URL                TOKEN     MODELS
* mine         us      http://localhost:8000    keychain  4
  acme-poc     eu      https://ai.acme.example  keychain  7

$ kong-ai-switch env use acme-poc
Active environment is now "acme-poc".

$ kong-ai-switch list
Environment: acme-poc

  MODEL      FORMAT     UPSTREAM         GATEWAY
* my-claude  anthropic  claude-opus-4-8  Acme Production

$ kong-ai-switch use my-claude
Switched Claude Code to "Claude Opus (prod)".
```

## Why route Claude Code through Kong

The API key never reaches the developer. Kong holds the upstream credential on the AI Model Provider entity and injects it, so rotating a vendor key touches one place rather than every laptop. In exchange you get token and cost accounting per team, rate limits and budgets, prompt guards and PII sanitisation, and failover across providers — all applied centrally to traffic the CLI is already sending.

## Download (macOS menu bar app)

Pre-built app (**latest release**, Apple Silicon / ad-hoc signed):

- [Latest GitHub Release](https://github.com/neojiang-kong/kong-ai-switch/releases/latest) (recommended)
- [Direct download: `KongAISwitch-macOS.zip`](https://github.com/neojiang-kong/kong-ai-switch/releases/latest/download/KongAISwitch-macOS.zip)
- [`dist/KongAISwitch-macOS.zip`](dist/KongAISwitch-macOS.zip)

Unzip, drag `KongAISwitch.app` into **Applications**, then open it. On first launch macOS may require **right-click → Open** (Gatekeeper) because the build is not Developer ID–notarized.

Environment setup in the app has a Konnect **Region** picker (Auto-detect, US, EU, AU, ME, IN, SG). Claude Desktop options — credential mode (Static JWT vs Interactive OIDC) and OIDC fields — live under the **Desktop…** button in the panel footer. **Default key…** saves one gateway API key for all models (with an overwrite option). With **Claude Code** selected, **Publish /model** fills Claude Code’s `/model` picker, and **Attribution…** edits cost-attribution headers. The app carries a Kong icon in Finder and Launchpad.

**Requirement:** [Node.js 20+](https://nodejs.org/) (`brew install node`). The CLI ships **inside the app** — no separate checkout or `npm install` needed.

### Automatic updates

From the first release that includes the updater, the app keeps itself current ([Sparkle 2](https://sparkle-project.org/)):

- It checks GitHub for a newer release shortly after launch and then every few hours. Open the panel and look at the bottom row: **Check for Updates…**, the current version, and two checkboxes (*Check automatically*, *Download automatically*).
- When a background check finds a new version, the menu bar item gets a ↓ badge and the panel shows **Version X is available — Install…**. Choosing it shows the release notes and then downloads, verifies, installs and relaunches the app in one step. No re-download, no drag-to-Applications.
- Updates are verified with an EdDSA signature before anything is installed; an archive that was altered or not signed with the Kong AI Switch release key is rejected.

**The first install of an updater-enabled version is still manual** (download the zip, drag to Applications, right-click → Open the first time). Older builds cannot update themselves. After that, no more manual downloads.

Things to know:

- Keep the app in `/Applications` (or `~/Applications`). Running it straight out of `~/Downloads` or from the zip makes macOS "translocate" it to a read-only location, and the updater cannot replace it there; move it to Applications and reopen it.
- The build is ad-hoc signed, not Developer ID–notarized. Updates the app downloads itself are not quarantined, so Gatekeeper does not prompt again after an update. Because the ad-hoc identity changes with each build, macOS may re-ask for folder/automation permissions after an update.
- The bundled CLI is inside the app, so an app update updates the CLI that the app runs too. A separately installed CLI (global npm, a checkout) is not touched; update that yourself.
- Needs network access to `github.com`. If an update fails, the app keeps running the current version; download the latest zip manually as above.

To rebuild the zip yourself:

```bash
cd macapp && ./build-app.sh release
ditto -c -k --keepParent build/KongAISwitch.app ../dist/KongAISwitch-macOS.zip
```

## Requirements

- Node.js 20 or newer
- A Kong AI Gateway 2.0 instance in Konnect, with at least one AI Model
- A Konnect personal access token ([generate one](https://cloud.konghq.com/global/account/tokens))

No AI Gateway yet? Kong's quickstart provisions a control plane and a local data plane:

```bash
curl -Ls https://get.konghq.com/ai | bash -s -- -k $KONNECT_TOKEN
```

## Setup

Define an environment once:

```bash
kong-ai-switch env add mine \
  --region us \
  --proxy-url http://localhost:8000 \
  --token kpat_...
```

Then sync and switch:

```bash
kong-ai-switch sync
kong-ai-switch list
kong-ai-switch use my-claude
```

Restart Claude Code afterwards to pick up the change.

## Working across orgs

Add one environment per org. Each keeps its own region, data plane address, token and synced model list, so switching is instant and syncing one never disturbs another.

```bash
kong-ai-switch env add acme-poc --region eu --proxy-url https://ai.acme.example --token kpat_...
kong-ai-switch env use acme-poc     # make it the default
kong-ai-switch list --env mine      # or act on one without switching
```

To hand a setup to a teammate, export it. **Credentials are never included** — the file carries the region, proxy URL and gateway, and the recipient supplies their own token.

```bash
kong-ai-switch env export acme-poc --out acme.json
# teammate:
kong-ai-switch env import acme.json
kong-ai-switch env set acme-poc --token kpat_their_own
```

## Where your token is kept

On macOS, tokens go to the login Keychain, so they stay out of your dotfiles and out of anything that greps your home directory. Elsewhere, or if the Keychain refuses, they fall back to `~/.kong-ai-switch/config.json` with owner-only permissions. The CLI always tells you which of the two actually happened rather than implying a guarantee the platform did not give.

`KONNECT_TOKEN` overrides both when set, which is what CI should use. Run `kong-ai-switch env list` to see where each environment's token is coming from.

## Commands

| Command | What it does |
| --- | --- |
| `env add <name>` | Define an environment: `--region`, `--proxy-url`, `--token`, `--gateway` |
| `env list` | Show every environment, its token source and model count |
| `env use <name>` | Make an environment the default |
| `env show [<name>]` | Full detail for one environment |
| `env set <name>` | Change any field, including rotating the token |
| `env remove <name>` | Delete an environment, its token and its cached models |
| `env export <name>` | Write a shareable definition with no credentials |
| `env import <file>` | Add a shared definition, optionally renaming with `--name` |
| `discover --token <pat>` | Find gateways and their proxy URLs from a token alone |
| `agents` | Every known coding agent, installed or not: which can be switched, and where each points |
| `sync` | Pull the model catalogue for an environment |
| `list` | Show switchable models for an agent. `--agent codex` to scope it, `--all` to include unusable ones, `--json` for scripting |
| `use <model>` | Point an agent at a model. `--agent codex`, `--agent cursor`, `--agent antigravity`, or `--agent claude-code,codex`. Also marks that Kong profile active for Claude Code |
| `profile list` | Claude Code routing modes: `official`, or `<env>/<model>` |
| `profile use official` | No gateway. Alias `anthropic`. Claude's own OAuth or subscription |
| `profile use <env>/<model>` | Activate a Kong profile (re-runs `use`) |
| `model-picker publish\|show\|clear` | Fill Claude Code’s `/model` list from synced anthropic models (see below) |
| `credential set-default\|set\|clear-default\|clear\|show` | Gateway API keys: one default for the environment, optional per-model overrides |
| `status` | Show where Claude Code points, and which environment it came from |
| `attribution set\|show\|clear` | Cost-attribution headers Claude Code or Codex (`--agent codex`) sends, per environment (see below) |

Every model command takes `--env <name>` to act on one environment without changing the active one.

## Profiles

A profile is a **routing mode** for Claude Code: where the next request goes. It is not a saved snapshot of settings, and it is not Kong Harnesses (no IdP, no fleet, no named bookmarks). v1 tracks Claude Code only.

| Profile | What it does |
| --- | --- |
| `official` (alias `anthropic`) | No gateway. Clears Switch-owned keys so Claude's own OAuth or subscription wins |
| `<env>/<model>` | A Kong environment plus a synced model. Activating it runs the same switch as `use` |

```bash
kong-ai-switch profile list
kong-ai-switch profile use official          # alias: anthropic
kong-ai-switch profile use acme-poc/my-claude
kong-ai-switch use my-claude --env acme-poc  # also marks acme-poc/my-claude active
```

The active profile is stored at `agents["claude-code"].activeProfile` in `~/.kong-ai-switch/state.json` (`"official"` or `{ "env", "model" }`). Model names may contain slashes; the id splits on the first slash only.

In the menu bar, select **Claude Code**. **Official Claude** is a radio next to the Kong models. The checkmark is the active profile. Choosing a Kong model selects that profile.

`official` removes `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_CUSTOM_HEADERS`, `ANTHROPIC_MODEL`, gateway hint / unknown-model enforcement keys, a Switch-published `modelPicker`, leftover CUSTOM_/DEFAULT_ picker aliases, and neutralises a Switch-installed attribution wrapper. Unrelated settings and env vars stay. Quit and reopen Claude Code afterward.

If `kong-harnesses` is installed (its config directory or the `kong-harnesses` executable), switching prints a warning and continues. Both tools rewrite Claude Code settings; the last one you use wins.

## Claude Code `/model` picker

Official Claude Code `/model` is not a full Kong catalogue by default. This tool can **publish** every Claude-reachable AI Model that shares one data-plane URL into Claude Code’s `modelPicker` (Claude Code **v2.1.242+**).

```bash
kong-ai-switch sync
kong-ai-switch model-picker publish
# or in the app: select Claude Code → Publish /model
```

That writes `modelPicker` in `~/.claude/settings.json` (and aligns `ANTHROPIC_BASE_URL`). Restart Claude Code, then run `/model`.

**Publish /model is Claude Code only.** Codex has no equivalent settings key — select **Codex** in the app and pick a model (or `kong-ai-switch use <model> --agent codex`).

**Codex needs the OpenAI Responses API, streamed.** Current Codex builds use `wire_api = "responses"`. Switch writes `base_url = "<route>/v1"` in `~/.codex/config.toml`, so Codex calls `<route>/v1/responses` on the data plane directly — there is no local proxy. Kong must stream that route as `text/event-stream` ending in `response.completed`; if it returns buffered JSON for `stream: true`, Codex fails with "stream closed before response.completed". Chat-only gateways that only expose `/chat/completions` will 404 — enable a `/v1/responses` route (or point Codex at an openai-format model on a gateway that already has one). `use --agent codex` probes `/v1/responses` and refuses chat-only URLs with a clear error.

- Only models with an **anthropic** format are included.
- Only models on the **same base URL** appear together — Claude Code sends one `ANTHROPIC_BASE_URL` for every `/model` choice. Path-per-model gateways still need `use` / the menu bar radio.
- `--replace-builtin false` keeps Anthropic’s built-in rows and appends Kong’s; default is `true` (Kong list only).
- `model-picker show` / `model-picker clear` inspect or remove the published block.

## Cost attribution for Claude Code

Kong AI Gateway can attribute spend by request headers such as `ai-cost-project` and `ai-cost-scm-repository`. Claude Code sends extra headers from `ANTHROPIC_CUSTOM_HEADERS` (one `Name: value` per line), and the request kind and agent type when `CLAUDE_CODE_GATEWAY_HINT_HEADERS=1`.

**Tags you get** in Kong AI cost management:

| Sent by Claude Code on its own | From the headers you add |
| --- | --- |
| Agent session, Agent ID, Parent agent | Source control provider (`ai-cost-scm-provider`) |
| Agent request kind, Agent type (need `CLAUDE_CODE_GATEWAY_HINT_HEADERS=1`) | Repository (`ai-cost-scm-repository`) |
| | Branch (`ai-cost-scm-branch`) |

`ai-cost-project` and any custom `--header` are sent as **additional headers** beyond those three tags. `attribution show` and the app's Attribution panel use the same three groups; `attribution show --json` adds them under `tags` (`autoSent`, `fromHeaders`, `additional`).

Attribution is stored **per environment and agent** in `~/.kong-ai-switch/config.json` (`attribution.claudeCode`, `attribution.codex`; a 0.2.7/0.2.8 record is read as Claude Code's), so each Konnect org or customer can carry its own project. It is applied on every `use --agent claude-code`, and immediately when Claude Code already points at that environment. In the app, select Claude Code (or Codex) and choose **Attribution…** in the footer. `--agent` defaults to `claude-code`.

```bash
kong-ai-switch attribution set --project payments-api --scm-provider github \
  --repository auto --branch auto --header 'ai-cost-team: platform'
kong-ai-switch attribution show
kong-ai-switch attribution clear
```

- **Static values** go into `~/.claude/settings.json` `env.ANTHROPIC_CUSTOM_HEADERS`, after the key-auth credential header (`apikey: …`) when there is one. The credential line is never replaced or dropped. Turning attribution off removes only the attribution lines and `CLAUDE_CODE_GATEWAY_HINT_HEADERS`.
- **`auto` repository/branch** are read from git when Claude Code starts. `settings.json` cannot run commands, so the switch writes `~/.kong-ai-switch/claude-attribution.sh`, which defines a `claude()` wrapper that adds `ai-cost-scm-repository` (from `git remote get-url origin`, normalised to `owner/repo`) and `ai-cost-scm-branch` (from `git branch --show-current`). Add this line to `~/.zshrc` once; kong-ai-switch never edits your rc files:

  ```bash
  [ -f "$HOME/.kong-ai-switch/claude-attribution.sh" ] && source "$HOME/.kong-ai-switch/claude-attribution.sh"
  ```

  The wrapper passes the headers both as the environment variable and through `claude --settings`, because `settings.json` `env` takes precedence over the inherited environment. Launches that do not go through the shell (IDE extensions, for example) still send the static headers.
- `CLAUDE_CODE_GATEWAY_HINT_HEADERS=1` is set whenever attribution is on; turn it off with `--hint-headers false`. `--header` is repeatable; `--remove-header <Name>` and `--clear-headers` drop custom ones.
- Header names must be valid HTTP tokens and values a single line. `apikey`, `Authorization` and `x-api-key` are reserved for the gateway credential.

### Codex

Codex reports more on its own, so only branch and project need headers.

| Sent by Codex on its own | From the headers you add |
| --- | --- |
| Agent session, Agent request kind, Repository, Source control provider, Commit, Agent ID, Parent agent, Agent type | Branch (`ai-cost-scm-branch`) |
| | Project (`ai-cost-project`) |

```bash
kong-ai-switch attribution set --agent codex --project payments-api --branch auto \
  --header 'ai-cost-team: platform'
kong-ai-switch attribution show --agent codex
kong-ai-switch use my-gpt --agent codex
```

- **Static values** (project, a fixed branch, custom headers) go into the managed `[model_providers.kong]` block of `~/.codex/config.toml` as an inline `http_headers = { … }` table, after the key-auth credential header, which is never dropped. Inline tables keep the provider table closed, so keys after it are never swallowed into a header table.
- **`--branch auto`** adds `env_http_headers = { ai-cost-scm-branch = "KONG_AI_SCM_BRANCH" }`; Codex sends that header when the variable is set. The switch writes `~/.kong-ai-switch/codex-attribution.sh`, a `codex()` wrapper that sets `KONG_AI_SCM_BRANCH` from `git branch --show-current` for each launch. Add it to `~/.zshrc` once:

  ```bash
  [ -f "$HOME/.kong-ai-switch/codex-attribution.sh" ] && source "$HOME/.kong-ai-switch/codex-attribution.sh"
  ```

  Outside a git repo, or when launched without the wrapper, the variable is unset and Codex omits the branch header.
- `--scm-provider`, `--repository` and `--hint-headers` are refused for Codex (it sends repository and provider itself). Turning attribution off removes only the attribution entries from `http_headers` and the `env_http_headers` line.

## What it writes

Each agent has its own config file, and only the keys this tool owns are touched. Claude Code uses `~/.claude/settings.json`; Claude Desktop gets its own profile in `~/Library/Application Support/Claude-3p/configLibrary/`; Codex gets a delimited block in `~/.codex/config.toml`, leaving the rest of that file verbatim.

`kong-ai-switch agents` reports `installed`, `foundAt`, and `switchable` for every known agent. One that is not on this machine still appears, with `installed` false. Detection states the binary or `.app` — Homebrew, `~/.local/bin`, nvm, fnm, Volta, asdf, directories already on `PATH`, and on macOS `/Applications` and `~/Applications` — and ignores the config files above. Claude Code is `claude` or `~/.claude/local`. Claude Desktop is `Claude.app` (`com.anthropic.claudefordesktop`). Codex is `codex`. GitHub Copilot is the `copilot` CLI, not the editor extension. Antigravity is `agy` or `Antigravity.app` (`com.google.antigravity`); consumer `Gemini.app` does not count. Stock Cursor.app, `cursor`, and `cursor-agent` are not Cursor Private Inference, so that row stays not installed until the private build has a path of its own.

Hermes (OpenAI chat completions) and OpenClaw stay in that list either way. An install is the `hermes` binary, `~/.hermes/hermes-agent`, or Hermes.app, or the `openclaw` binary or `~/.openclaw`. They are not switch targets. `use --agent hermes` or `openclaw` refuses without writing their config. Finding OpenClaw does not mean the CLIs it can launch are installed.

Cursor follows [Magpie](https://github.com/yetone/magpie)'s Cursor Private Inference wiring. That build reads `CURSOR_LOCAL_AGENT_BASE_URL` and `CURSOR_LOCAL_AGENT_API_KEY`; the regular Cursor editor and `cursor-agent` do not. The switch writes those two variables to `~/.kong-ai-switch/cursor-local.env` and, on macOS, sets them for the user session with `launchctl` so an app opened from the Dock sees them. It does not edit `~/.cursor`. Quit Cursor Private Inference completely and open it again. A base URL or API key in its Open configuration overrides the variables. `launchctl` forgets them at logout; the next switch sets them again.

Antigravity uses Google’s enterprise gateway mode and talks straight to Kong AI Gateway — there is no local proxy. Gemini-format Kong models use Antigravity’s native Gemini wire (`wireProtocol=genai`, `/v1beta/models/{model}:streamGenerateContent`); openai-format models (including dual-format ones) use OpenAI Chat Completions (`wireProtocol=openai`, `/v1/chat/completions`). An OpenAI-format pool must accept tools on Chat Completions: OpenAI reasoning models such as gpt-5.6-luna / gpt-6.2-sol reject tools + `reasoning_effort` there, so prefer Gemini-format models for Antigravity. Antigravity always sends `Authorization: Bearer`; for Kong key-auth Switch puts the consumer key in `gateway.customHeaders` / `AGY_LLM_GATEWAY_HEADERS` (`apikey` or `X-API-Key`) and keeps a placeholder bearer. `use --agent antigravity` writes `~/.antigravity/settings.json` (desktop), `~/.gemini/antigravity-cli/settings.json` (`model` only; removes `modelProvider`), `~/.kong-ai-switch/antigravity-gateway.env`, `~/.kong-ai-switch/bin/agy` (PATH shim that always loads the env), and `~/.kong-ai-switch/antigravity.sh` (an `agy()` wrapper), and on macOS sets `AGY_LLM_GATEWAY_*` with `launchctl` for Dock launches. Quit Antigravity.app completely and open it again. The CLI does not read desktop settings alone — Switch installs a managed PATH prepend + source block into `~/.zshrc` when missing (and into `~/.bashrc` only if that file already exists); open a new terminal after the first install. Prefer bare `agy` over an absolute path to `~/.local/bin/agy`:

```bash
# >>> kong-ai-switch antigravity (managed) >>>
export PATH="$HOME/.kong-ai-switch/bin:$PATH"
[ -f "$HOME/.kong-ai-switch/antigravity.sh" ] && source "$HOME/.kong-ai-switch/antigravity.sh"
# <<< kong-ai-switch antigravity (managed) <<<
```

Later switches are idempotent and do not duplicate the block. Every `agy` then loads the Kong gateway env automatically.

For Claude Code, switching rewrites four keys under `env` and leaves everything else alone:

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "http://localhost:8000",
    "ANTHROPIC_MODEL": "my-claude",
    "ANTHROPIC_AUTH_TOKEN": "kong-ai-gateway",
    "CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT": "1"
  }
}
```

Your own settings and environment variables survive untouched. Writes are atomic, and a settings file that is not valid JSON is reported rather than overwritten.

## Three things worth knowing

**The model name you switch to is Kong's, not the vendor's.** An AI Model is a virtual model: `my-claude` may route to `claude-opus-4-8`, or load-balance across several providers. Send the upstream name and Kong will not route it. This tool always offers Kong's identifier, taking `config.route.model.values[0]` when an alias is set and the entity `name` otherwise.

**Each agent speaks one protocol, so the model list is scoped to it.** Claude Code and Claude Desktop speak the Anthropic Messages API; Codex speaks OpenAI **Responses** (`/v1/responses`), not chat completions alone. The same gateway can serve both, but a given AI Model is reachable only from agents matching its `formats[].type`, and Codex additionally needs streaming `/v1/responses` on that data plane. A model the selected agent cannot call is hidden from `list` and refused by `use`, with an explanation, rather than being offered as a switch that would 404.

The upstream vendor is unconstrained, because Kong translates: an AI Model with `formats[].type: anthropic` over a GPT-5 target works fine from Claude Code.

**The data plane address cannot always be discovered.** AI Gateway runs hybrid: Konnect manages the control plane, but data plane nodes run in your own infrastructure behind your own DNS. Kong's `proxy_urls` field is used when an operator has set it; otherwise supply `--proxy-url` or `KONNECT_PROXY_URL`. There is nothing to auto-detect.

## Which models are offered

A model appears in `list` when it is enabled in Kong, is a `model` type rather than a batch `api` type, declares the `generate` capability, serves a format the selected agent speaks, and has a reachable data plane address. Anything excluded is reported with a reason, so a missing model is never a silent mystery.

Models behind an AI Auth Strategy need a consumer credential, via `--token` or `KONG_AI_TOKEN`. That is separate from the Konnect token, which is used only to read the catalogue.

## Gateway API keys (shared default + overrides)

If every model in an environment uses the **same** consumer key, save it once:

```bash
kong-ai-switch credential set-default --token 'your-shared-key'
# replace the default and drop per-model overrides:
kong-ai-switch credential set-default --token 'new-shared-key' --clear-overrides
```

Precedence when switching: `--token` / UI paste → `KONG_AI_TOKEN` → **per-model override** → **environment default**.

```bash
# overwrite one model with a different key (wins over the default)
kong-ai-switch credential set claude-opus-5-5 --token 'other-key'
kong-ai-switch credential clear claudecode          # drop override; fall back to default
kong-ai-switch credential show                      # default + which models override it
```

In the app: **Default key…** in the footer, or when entering a key check **Also save as default for all models** and optionally **Overwrite / clear per-model keys**.

## Scope

Built and verified against the Konnect AI Gateway API (OAS 3.0, spec 2.0.3), for Claude Code, Claude Desktop, Codex CLI, GitHub Copilot, Cursor Private Inference, and Antigravity on Konnect-managed gateways. `agents` lists each of those whether or not it is installed. Hermes and OpenClaw are detected the same way and are not switched.

Not covered: self-hosted Kong Gateway without Konnect, where AI Models do not exist as entities and discovery would mean enumerating `ai-proxy-advanced` plugins through the Admin API. Qwen Code CLI would reuse the same sync with its own config writer in `src/config/agents.js`.

## Development

```bash
npm test
cd macapp && swift run KongAISwitchChecks   # Swift checks (no Xcode needed)
```

### Cutting a release (maintainers)

The app updates itself from an `appcast.xml` attached to the **latest GitHub release** (`…/releases/latest/download/appcast.xml`). Every release must therefore ship two assets: the zip and the appcast. `v<version>` tags and the `KongAISwitch-macOS.zip` name are part of the contract; the appcast points at `…/releases/download/v<version>/KongAISwitch-macOS.zip`.

```bash
# 1. Bump "version" in package.json and add a CHANGELOG entry. build-app.sh derives
#    CFBundleShortVersionString (X.Y.Z) and CFBundleVersion (X*10000+Y*100+Z) from it.
# 2. Build, verify and zip the app (do not re-zip after step 3; the signature covers the exact bytes).
macapp/build-app.sh release
macapp/scripts/verify-app.sh
ditto -c -k --keepParent macapp/build/KongAISwitch.app dist/KongAISwitch-macOS.zip
# 3. EdDSA-sign the zip and write dist/appcast.xml (git-ignored; it is a release asset).
macapp/make-release.sh
# 4. Commit + push, then publish BOTH assets.
gh release create v<version> dist/KongAISwitch-macOS.zip dist/appcast.xml \
  --title "Kong AI Switch <version>" --notes-file <notes.md>
# 5. Confirm the feed is live.
curl -fsSL https://github.com/neojiang-kong/kong-ai-switch/releases/latest/download/appcast.xml
```

If a release already exists, attach with `gh release upload v<version> dist/KongAISwitch-macOS.zip dist/appcast.xml --clobber`. Never publish a release (or make it "latest") without `appcast.xml`: installed apps would see a 404 feed.

**Signing key.** Sparkle's EdDSA private key lives in the maintainer's login Keychain (item `https://sparkle-project.org`, account `ed25519`), created by `macapp/.build/artifacts/sparkle/Sparkle/bin/generate_keys`. Only the public key (`SUPublicEDKey`, in `macapp/build-app.sh`) is committed. Back the private key up once and keep it in a password manager:

```bash
macapp/.build/artifacts/sparkle/Sparkle/bin/generate_keys -x ~/kong-ai-switch-sparkle.key   # export, then store safely and delete the file
macapp/.build/artifacts/sparkle/Sparkle/bin/generate_keys -f ~/kong-ai-switch-sparkle.key   # import on another Mac
```

If the key is lost, installed apps cannot verify any further update and everyone must reinstall manually. `make-release.sh` refuses to sign if the key in the Keychain does not match the app's `SUPublicEDKey`.

To exercise an update locally without touching GitHub, serve a signed zip and an appcast on `http://127.0.0.1`, build a test copy of the app with `SUFeedURL` pointed at it and `NSAppTransportSecurity → NSAllowsLocalNetworking` added to its Info.plist (never ship that), and use a throwaway bundle identifier so it does not share preferences with your real install.

## License

MIT. Inspired by [cc-switch](https://github.com/farion1231/cc-switch) by Jason Young, also MIT; this is an independent implementation rather than a code fork.
