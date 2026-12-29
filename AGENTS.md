# Repository guide

This is the root guide for agents. Read it first. Before editing under `apps/`, `packages/`, `tools/`, `e2e/`, `skills/`, `design-templates/`, `mocks/`, or `.github/`, read the matching directory-level `AGENTS.md`.

Read [`DEVELOPMENT.md`](DEVELOPMENT.md) before product, API, schema, migration, or UI work; it is the terminology and concept clarification source.

## Agent skills

Select the installed `mattpocock-skills` workflow when the user's request matches one of these intents. Use the meaning of the request, including plain-language requests in Chinese, to select the skill automatically. Read the selected skill's instructions before starting and follow applicable repository rules. If the skill is unavailable, handle the request using this guide.

| Request | Skill |
| --- | --- |
| Diagnose a bug, error, or performance regression | `mattpocock-skills:diagnosing-bugs` |
| Develop a feature or fix test-first, or add integration tests | `mattpocock-skills:tdd` |
| Review a diff, branch, or merge request | `mattpocock-skills:code-review` |
| Draft a GitLab merge request description | `mattpocock-skills:pr` |
| Design or improve a module interface, boundary, or testability | `mattpocock-skills:codebase-design` |
| Clarify domain terminology or write an ADR | `mattpocock-skills:domain-modeling` |
| Stress-test a plan through a focused interview | `mattpocock-skills:grilling` |
| Build a throwaway prototype to answer a design question | `mattpocock-skills:prototype` |
| Research a technical question and record the findings in the repository | `mattpocock-skills:research` |
| Write or revise agent guidance such as `AGENTS.md` or a skill | `mattpocock-skills:writing-for-agents` |
| Build an interactive wizard for setup steps a human must perform | `mattpocock-skills:wizard` |

For tracker tasks, follow the [GitLab issue tracker guide](docs/agents/issue-tracker.md) and its [triage label mappings](docs/agents/triage-labels.md). For domain modeling, follow the [domain documentation guide](docs/agents/domain.md) for the existing `CONTEXT.md` glossary and `docs/adr/` layout.

## Core documentation

- Product and onboarding: `README.md`, `QUICKSTART.md`.
- Contribution and environment: `CONTRIBUTING.md`, including the Chinese variants under `docs/i18n/`.
- Product UI conventions: `standards/README.md`.
- Before adding or changing category filters, content-type switches, or navigation Tabs, read `standards/tabs.md` for scenario selection and follow its linked component recipes.
- Preview comment positioning, interaction capture, replay, and legacy recovery must follow the observer workflow in [Preview comment positioning](docs/preview-comment-positioning.md).
- Before changing chat composer panel styles, read `standards/composer-panels.md`; equivalent panels in home chat and task chat must be updated together.
- Architecture and protocols: `docs/architecture.md`, `docs/skills-protocol.md`, `docs/agent-adapters.md`, `docs/modes.md`.
- Current plans and review rules: `docs/code-review-guidelines.md`, `docs/references.md`, `specs/current/maintainability-roadmap.md`.
- CI scope methodology: `specs/current/ci.md`; required before changing planner confidence, routing, omission policy, `.github/config/scopes.json`, or `.github/scripts/scopes.py`.
- Packaged updater and cache: `tools/pack/AGENTS.md` and `tools/pack/CACHE.md` before touching updater identity/UI, installer behavior, release channels, or build-cache keys.
- Directory guidance: `.github/AGENTS.md`, `apps/AGENTS.md`, `packages/AGENTS.md`, `tools/AGENTS.md`, `e2e/AGENTS.md`.
- `docs/spec.md` and `docs/roadmap.md` are archived; do not treat dated decisions as current behavior.

## Workspace map

- Workspace roots come from `pnpm-workspace.yaml`: `apps/*`, `packages/*`, `shells/*`, `tools/*`, and `e2e`.
- `apps/web`: Next.js 16 App Router + React 18 web runtime. Do not restore `apps/nextjs`.
- `apps/daemon`: privileged local daemon, `/api/*`, agent spawning, skills, artifacts, static serving, and the `od` CLI.
- `apps/desktop`: Electron shell; discovers the web URL through sidecar IPC.
- `apps/packaged`: thin packaged Electron runtime and `od://` entry glue.
- `apps/closure`: independently distributable OpenDesign Closure content.
- `apps/landing-page`: standalone Astro marketing/catalog site, not part of product runtime.
- `packages/contracts`: pure TypeScript web/daemon contract layer.
- `packages/sidecar-proto`, `packages/sidecar`, and `packages/platform`: business protocol, generic sidecar runtime, and OS process primitives.
- `packages/standalone`: shell-neutral metadata, verification, materialization, generation, and launcher contracts.
- `shells/terminal`: official Node carrier and terminal lifecycle commands.
- `tools/dev`, `tools/pack`, `tools/serve`, `tools/release`: local lifecycle, packaging, fixtures, and release control planes.
- `e2e`: user-level smoke tests and Playwright UI automation.
- `standards`, `skills/`, `design-templates/`, `design-systems/`, `craft/`, and `mocks/` maintain UI recipes, executable skills, templates, tokens, craft rules, and replay mocks.
- `apps/nextjs` and `packages/shared` are removed. Do not recreate or reference them.

## Runtime and lifecycle

- Runtime target is Node `24.22.3` (pinned in `.node-version` and `mise.toml`; `package.json#engines` keeps `~24` for compatibility) and `pnpm@10.33.2`. Do not use Node 22.
- TypeScript-first applies to project-owned entrypoints, modules, scripts, tests, reporters, and configs. Generated `dist/*.js` is runtime output.
- New `.js`, `.mjs`, or `.cjs` files need an explicit generated/vendor/compatibility reason and must pass `pnpm guard`.
- Windows native is best-effort. On Windows, install Node 24.22.3 and use `npm install -g pnpm@10.33.2`; `corepack enable` may fail with EPERM. `better-sqlite3` is built from source and requires Visual Studio Build Tools 2022 or newer.
- Use `pnpm tools-dev` as the only local development lifecycle entrypoint. Do not add or restore `pnpm dev`, `pnpm dev:all`, `pnpm daemon`, `pnpm preview`, or `pnpm start`.
- `tools-dev` governs ports with `--daemon-port` and `--web-port`. It exports `OD_PORT` for the web proxy target and `OD_WEB_PORT` for the web listener; do not use `NEXT_PORT`.
- Run `pnpm install` after changing package manifests, workspace layout, command entrypoints, bin/link-related content, or workspace package membership.

## Daemon data paths

- `apps/daemon/src/server.ts` resolves `OD_DATA_DIR` into `RUNTIME_DATA_DIR` at startup.
- Every daemon-owned path derives from `RUNTIME_DATA_DIR` or a constant derived from it. This includes artifacts, SQLite, app config, memory, MCP config/tokens, automation state, plugin state, connector credentials, generated files, sandbox logs, and agent runtime homes.
- `PROJECTS_DIR` is the managed task-directory root under the legacy `projects` path. Imported-folder projects are the explicit exception and use `metadata.baseDir` for the user-selected external workspace.
- Agent subprocesses receive the daemon's resolved data root as `OD_DATA_DIR`; do not infer it from cwd.
- `tools-dev --namespace <name>` isolates runtime/log/IPC names only. An isolated daemon data root must be supplied explicitly as `OD_DATA_DIR` to the daemon process.
- Packaged code resolves the final namespace-scoped data root and passes it to the daemon as `OD_DATA_DIR`. Daemon code must not derive packaged paths from app names, Electron `userData`, ports, channel names, or namespace names.
- Narrow exceptions: `OD_MEDIA_CONFIG_DIR` applies only to `media-config.json`; `OD_LEGACY_DATA_DIR` is migration-import source only; external tool homes such as `CODEX_HOME` are integration inputs, not daemon data roots.
- Do not document concrete daemon data directories, recommended mounts, shared roots, or example data roots. Do not reuse cwd-relative legacy defaults, environment recomputation, or fallback database roots. If a path rule is not covered here, request a core-maintainer decision in the PR.

## Boundaries and contracts

- Keep root scripts for repo-level checks and control planes only: `pnpm guard`, `pnpm typecheck`, `pnpm tools-dev`, `pnpm tools-pack`, and `pnpm tools-serve`. Build/test commands are package-scoped or tool-scoped; do not add aggregate root aliases.
- Tests under apps, packages, and tools live in a package-level `tests/` sibling to `src/`; keep `src/` source-only. Playwright UI tests belong in `e2e/ui/`.
- Apps must not import another app's private `src/` or `tests/`. In particular, web must not import daemon internals; web/daemon integration belongs behind HTTP APIs, `packages/contracts`, and app-local providers.
- Shared API DTOs, SSE event unions, error shapes, task shapes, and example payloads go in `packages/contracts` and are updated before divergent web/daemon wiring.
- `packages/contracts` is pure TypeScript. It must not depend on Next.js, Express, Node filesystem/process APIs, browser APIs, SQLite, daemon internals, or sidecar control-plane types.
- Cross-app or cross-runtime consistency checks belong in `e2e/tests/` when they observe more than one boundary. Promote reusable logic to a pure package.
- Sidecar awareness belongs in `apps/<app>/sidecar` or the desktop sidecar wrapper. Sidecar process stamps have exactly `app`, `mode`, `namespace`, `ipc`, and `source`.
- Orchestration layers call package primitives; do not hand-build `--od-stamp-*` args or process-scan regexes.
- Packaged runtime paths are namespace-scoped and independent of ports. Default runtime files use `<project-root>/.tmp/<source>/<namespace>/...`; POSIX IPC sockets use `/tmp/hi-design/ipc/<namespace>/<app>.sock`.

## Capability exposure

- Every user-facing capability must be reachable through web UI and the `od` CLI. Both surfaces call the same `/api/*` endpoints and use the same `packages/contracts` DTOs.
- New capabilities land as one closure: daemon HTTP route, contract type in `packages/contracts/src/api/`, UI surface in `apps/web`, and `od` subcommand registered through `SUBCOMMAND_MAP`.
- CLI commands support `--json` and `--prompt-file <path|->` where prompts are accepted.
- Do not describe a UI-only capability as CLI-composable. The PR surface checklist must reflect both surfaces or explain why one is genuinely inapplicable.

## GitHub automation

- Read `.github/AGENTS.md` before editing workflows, scripts, actions, trusted writes, handoff artifacts, or topology checks.
- Prefer expressing follow-on flows through `ci.yml` plus the existing `comment.atom.yml`, `autofix.atom.yml`, or `report.atom.yml`. Keep handoff naming, layout, and parsing centralized in `.github/scripts/handoff.py`.

## Release model

- `beta` and `stable` directly build macOS arm64/x64 and Windows x64 from the selected ref. `stable` publishes a GitHub latest release; `beta` publishes a prerelease.
- `prerelease` remains the tools-release/R2 validation lane. Dedicated `preview` and `betas` entrypoints are retired.
- Build success is not packaged-client acceptance. Stable identity remains `Hi Design Team`; the co-installable beta channel is branded `Hi Design Team Beta` so both clients can run side by side with isolated install, data, shortcut, registry, and single-instance identities. Channel distinction lives in namespaces, appIds, registry keys, and updater feeds.
- Windows beta updater validation must use `release-beta-win`. See `tools/pack/AGENTS.md` for acceptance.

### Hi Design Actions release dispatch

When the user asks for a Hi Design Team beta or stable package, use the release dispatcher instead of hand-writing a `gh workflow run` command:

```bash
pnpm exec tsx scripts/release-hidesign-actions.ts plan --channel beta --json
pnpm exec tsx scripts/release-hidesign-actions.ts plan --channel stable --json
pnpm exec tsx scripts/release-hidesign-actions.ts run --channel beta --version <confirmed-version> --ref dev --workflow-ref dev --yes
pnpm exec tsx scripts/release-hidesign-actions.ts run --channel stable --version <confirmed-version> --ref dev --workflow-ref dev --yes
```

Agent workflow:

1. Before any GitHub build, make the GitHub repository `bogodvichi/hi-design` branch `dev` match the Iris remote `origin/dev`. Compare them directly with `git ls-remote origin refs/heads/dev` and `git ls-remote https://github.com/bogodvichi/hi-design.git refs/heads/dev`; do not add a `bogodvichi` remote to Iris or create `refs/remotes/bogodvichi/dev` in Iris, do not infer state from a dirty or unpushed local working tree, and do not decide what Iris should contain. If the remote SHAs differ, synchronize the GitHub branch `refs/heads/dev` on `bogodvichi/hi-design` to the authoritative Iris `origin/dev` commit. On this user's machine, prefer the local mirror at `E:\workspace\proj\github\bogodvichi\hi-design-dev`; do not assume that path exists for other contributors, and resolve or create the appropriate mirror locally if it is absent. Do not dispatch while the remote SHAs differ.
2. Run `plan` first and inspect the dispatch ref, latest beta/stable release, remote `package.json` version, suggested version, tag, overwrite plan, and beta smoke inputs. Without an explicit `--version`, the dispatcher suggests the next available small iteration and never overwrites an existing release or tag. An explicit `--version` means the user intends to overwrite that exact version if it already exists; the plan must then clearly list the release/tag deletion. `--overwrite` is an additional explicit override, but destructive deletion still happens only after run confirmation.
3. Present the exact workflow, release version, tag, dispatch ref, deletion plan when overwriting, and any risk (older/equal release, or existing tag). Ask the user for explicit confirmation; do not treat planning as permission to dispatch.
4. Only after confirmation, run the matching `run` command with the confirmed version and `--ref dev --workflow-ref dev --yes`. The dispatcher requires `--version` whenever `--yes` is used; interactive TTY confirmation is the fallback for a human running the command directly. If the confirmed version already exists, run deletes only that existing release and its tag before dispatching.
5. By default, watch the run and wait for release assets. Use `--no-watch` only when the user explicitly asks to dispatch without waiting.

6. After the watched run succeeds and release assets are available, run the two-stage completion flow from this local machine. Do not send notifications from GitHub-hosted runners because they cannot reach Hiklink. By default, stage 1 and stage 2 each require explicit user confirmation before execution. Treat confirmation as scoped to the concrete action the user actually approved. A vague reply such as “continue” or “okay” confirms only the action just presented; do not infer that it also waives a later stage's confirmation. If the user explicitly says “直接确认”, “免确认执行”, “全程自动执行”, “两步都不用问我”, or communicates an equally clear intent to skip confirmation, treat that as advance authorization for the scope they stated. A broad phrase made in the context of the release covers both stages; a step-specific instruction covers only that stage.

   During both stage 1 and stage 2, proactively report concise progress in the conversation at useful milestones without waiting for the user to ask. For stage 1, report when rendering or preparation begins and when delivery finishes or fails, with delivered and failed recipients as applicable; if delivery is slow, report useful recipient-level progress rather than waiting silently. For stage 2, report when the deployment process starts, at meaningful observed download or file-processing milestones, before each retry, and when the deployment advances to completion or its optional update action. Report observed counts, bytes, or named assets only when they were actually checked, and never invent an unsupported percentage. When a long-running operation has no reliable progress metric, report the known phase and elapsed time at roughly one-minute intervals rather than waiting silently; do not flood the conversation when the state has not changed. Report actionable errors or unexpected retries immediately. These conversational progress updates do not authorize extra outbound notifications and are not substitutes for the formal Hiklink messages.

   For stage 1, render `1/2` for every recipient configured in `.config.json` `nofityUsers` with the GitHub release tag URL. As soon as the watched dispatch run succeeds, execute the dry run and then the real send automatically; Hiklink delivery itself never requires a separate user confirmation. For stage-2 deployment execution, the normal action-confirmation rules still apply:

```bash
node --experimental-strip-types scripts/notify-release-hiklink.ts --step 1 --channel <channel> --version <confirmed-version> --dry-run
node --experimental-strip-types scripts/notify-release-hiklink.ts --step 1 --channel <channel> --version <confirmed-version>
```

   Stage 2 starts only after stage 1 has completed successfully. It has two deployment modes: `versions` and `latest`. `versions` is the default and deploys only `<downloadBase>/<channel>/versions/<tag>`; it downloads installers (`dmg` / `exe`) and their supporting metadata/checksum assets, but never downloads payload upgrade packages or payload checksums. It never creates or updates `<downloadBase>/<channel>/latest`. `latest` additionally downloads both installers and payload upgrade packages, publishes that version directory to the channel `latest` location, and then runs the project-local release-page update script after deployment succeeds. Use `latest` only when the user's real intent clearly requests publishing and pushing the upgrade package, such as “发布并推送升级包” or an equivalent instruction. A general instruction to run stage 2, a confirmation, or an instruction that merely mentions upgrades without clearly requesting publishing `latest` does not opt into `latest` mode. Render the selected server deployment command and present it for confirmation unless the user has already authorized stage 2 without confirmation; state whether this is the first fresh run after a rebuilt release (`--fresh`) or a stage-2 retry. The first fresh run clears the existing same-version directory (and the channel `latest` directory in `latest` mode) before downloading. A stage-2 retry omits `--fresh`, leaves all existing files in place, and only downloads missing mode-relevant assets. Execute stage 2 only after receiving that confirmation or recognizing valid advance authorization. For the default path:

```bash
node --experimental-strip-types scripts/run-hidesign-release.ts --channel <channel> --version <confirmed-version> --mode versions --dry-run
node --experimental-strip-types scripts/run-hidesign-release.ts --channel <channel> --version <confirmed-version> --mode versions --fresh
```

   When the user clearly requests publishing and pushing the upgrade package, use:

```bash
node --experimental-strip-types scripts/run-hidesign-release.ts --channel <channel> --version <confirmed-version> --mode latest --fresh
```

The server deployment script reads `serverIp`, `serverUser`, `serverPwd`, `downloadBase`, `repo`, `token`, `downloader`, and `urlBase` from the ignored project-root `.config.json`; it does not use server desktop shortcuts. The default timeout is 180 minutes and the default and maximum retry budget is 50 attempts. The deployment script treats an expected asset as downloaded when the file exists at `<downloadBase>/<channel>/versions/<tag>`; it neither checks byte size nor computes SHA256 and, without `--fresh`, does not delete or overwrite an existing file. Only missing assets are downloaded; after a download reports success, the script does not perform additional content verification. GitHub's automatically generated `<tag>.zip`, `<tag>.tar.gz`, and `<version>.zip` / `<version>.tar.gz` source archives are intentionally not downloaded. Stop for a persistent deployment/config error. Retrying the same stage-2 operation with the same channel, version, and mode after such a failure is a continuation of the already approved operation, must omit `--fresh`, and does not require a fresh confirmation; a new deployment action after success, or a retry that changes the channel, version, or mode, does.

   The release-page update is an optional action within stage 2, not a separate stage. It applies only when the actual deployment mode is exactly `latest`; `versions`, whitespace differences, aliases, or inferred intent from other wording must not trigger it. Only after the stage-2 deployment exits successfully, automatically execute the project-local `update-release.bat` logic synchronously as part of stage 2. This optional action requires no user confirmation and sends no separate outbound notification, such as an additional Hiklink message. If it fails, stop and report the failure. As soon as the stage-2 run and any required optional action have all succeeded, execute the `2/2` dry run and then the real send automatically; Hiklink delivery itself never requires a separate user confirmation. Both stages include the current computer username as the builder (`构建人`). The stage-2 message must reflect the actual deployment mode: `versions` displays `内网服务器同步成功（不推送）`, and `latest` displays `内网服务器同步成功（推送到端）`. The notification command defaults to `versions`; pass `--mode latest` only for a `latest` deployment, and pass `--mode versions` when overriding an inherited or previously specified mode for a `versions` deployment. Send it to every recipient configured in `.config.json` `nofityUsers` with the Pixso per-version download URL. For the default `versions` deployment:

```bash
node --experimental-strip-types scripts/notify-release-hiklink.ts --step 2 --channel <channel> --version <confirmed-version> --dry-run
node --experimental-strip-types scripts/notify-release-hiklink.ts --step 2 --channel <channel> --version <confirmed-version>
```

   For a `latest` deployment:

```bash
node --experimental-strip-types scripts/notify-release-hiklink.ts --step 2 --channel <channel> --version <confirmed-version> --mode latest --dry-run
node --experimental-strip-types scripts/notify-release-hiklink.ts --step 2 --channel <channel> --version <confirmed-version> --mode latest
```

The notification scripts build the GitHub URL from `repo` and the Pixso URL from `urlBase`; pass `<confirmed-version>` without the leading `v`. The dispatcher requires the ignored project-root `.config.json` and supports `--config <path>` or `HIDESIGN_RELEASE_CONFIG`; it does not fall back to another default config. Keep the existing release config shape, including `repo` and `token`, inside `.config.json`; never log or commit token material. For beta, override smoke coverage with `--mac-smoke <skip|core|full>` and `--win-smoke <skip|core|full>`. Stable does not accept smoke inputs. Dispatch only a ref that exists remotely; for releases, use the dev SHA preflight above before dispatching.

## Web conventions

- Reuse `@open-design/components` primitives when available. Add a focused primitive to `packages/components` rather than expanding app-local raw classes.
- Black primary actions, including new-task and share buttons, default to `<Button variant="primary">` from `@open-design/components`. Follow the [shared primary-button rules](standards/components.md#主操作按钮): local appearance variations are limited to height and border radius, except for the scenario exceptions explicitly listed there; typography, icons, padding, spacing, colors, and interaction states otherwise use the shared contract.
- `apps/web/src/index.css` is import-only. Shared globals live under `apps/web/src/styles/`; new component styles use CSS Modules next to the component.
- Preserve cascade semantics during CSS moves. Keep global class names only for deliberate shared contracts and document their owner.
- Typed i18n keys are defined first in `apps/web/src/i18n/types.ts` and then in both `en` and `zh-CN` locale files.
- Clarifying questions are emitted inline as the `<question-form>` artifact; answers flow back as the next user message through `POST /api/chat`.
- HTML preview bridges inject only through the srcDoc path. Extend `UrlLoadDecision` for new srcDoc-only features.

## Hi Design Web operations

- Keep `hidesign-web` self-contained. Its runtime packages belong under `hidesign-web/packages`; never reference the repository workspace `packages/` or an external `D:\platform\packages` / `E:\platform\packages` tree.
- Server migration and deployment backups for `10.15.68.104` must be stored under `E:\platform\`, never on `D:`. Back up both databases and the affected application directories before changing production code, and never write credentials into backup scripts, documents, or logs.
- Keep local `hidesign-web` aligned with the 7002 tree at `D:\platform\hidesign-web`; the legacy 7003 tree is at `E:\platform\hidesign-web-offical`.

## Validation

- Before adding or repairing tests, follow `docs/testing/test-efficiency.zh-CN.md`.
- Regular work needs at least `pnpm guard`, `pnpm typecheck`, and package-scoped tests/builds matching the changed files.
- Replay agent-stream/parser changes with suitable recorded mock sessions where possible.
- E2E tests needing a runtime use the shared tools-dev harness. Playwright imports `test`/`expect` from `@/playwright/suite`, not directly from `@playwright/test`.
- Desktop validation uses `pnpm tools-dev` plus `pnpm tools-dev inspect desktop status`. Stamp/namespace changes validate two concurrent namespaces and desktop inspect/screenshot output.
- If `pnpm-lock.yaml` affects Nix packaging, refresh `nix/pnpm-deps.nix` with `pnpm nix:update-hash` and run `nix flake check --print-build-logs --keep-going` when maintaining the flake.

### Production compatibility (mandatory)

Before every code change, assess how it affects the packaged client on macOS and Windows, including architecture-specific behavior. Keep features and user experience consistent between development and packaged builds except for explicitly designed differences. Packaged code must run without development-only paths, dependencies, environment variables, or services.

Run the baseline checks above and apply every matching row. For packaged checks, follow [the packaging guide](tools/pack/AGENTS.md) and test an actual build of the change on each affected platform and architecture.

| Change | Required validation |
| --- | --- |
| Copy, colors, or spacing only | Baseline checks. |
| UI interactions or business logic | Run focused functional tests for the changed flows. |
| Runtime paths, static assets, resource loading, or runtime dependencies | Check the packaging configuration and final artifact for missing or stale files. Smoke-test the affected feature in the packaged client. |
| Startup, native modules, or packaging configuration and scripts | Verify the packaging configuration and final artifact, cold-start the packaged client, and smoke-test the affected flows. |

Add a regression test for every packaged-only bug fix. Report which packaged targets and flows passed or failed. If a required check is blocked, identify the unverified targets and flows, the blocker, and the remaining risk. Never claim packaged acceptance from development tests, type checks, or build success alone.

## PR expectations

- Use `.github/pull_request_template.md`. Explain both the use case and pain, then describe user-visible behavior rather than implementation detail.
- The surface checklist must include every touched surface, including extension points, CLI flags, env vars, i18n keys, and new root dependencies.
- UI changes include entry-point screenshots; before/after is preferred for behavior changes. Bug fixes link a red-spec reproduction.
- Follow `docs/code-review-guidelines.md`. Blocking feedback focuses on correctness, security/secrets, data integrity, boundaries, contract/migration breakage, validation gaps, or high-risk maintainability.
- Commits must not include `Co-authored-by` or any other co-author metadata.

## Common commands

```bash
pnpm install
pnpm tools-dev
pnpm tools-dev status --json
pnpm tools-dev logs --json
pnpm tools-dev inspect desktop status --json
pnpm tools-dev stop
pnpm tools-dev check

pnpm guard
pnpm typecheck

pnpm --filter @open-design/web typecheck
pnpm --filter @open-design/web test
pnpm --filter @open-design/daemon test
pnpm --filter @open-design/tools-dev build
```
