import type { BuildRecipe, CompiledArtifactBuild, DeveloperToolsStatus, PreviewLaunchConfig } from '@open-design/contracts';
import path from 'node:path';
import { redactSecrets } from '../redact.js';

export function agentOdCliEntry(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? '& $env:OD_NODE_BIN $env:OD_BIN' : '"$OD_NODE_BIN" "$OD_BIN"';
}

const preferBuiltInPreview = '普通 HTML 默认使用客户端内置成果预览，包括有交互脚本和本地资源的页面。用户明确要求启动服务时按该操作执行。其他情况下，只有内置预览无法满足的必要运行条件（例如必须验证服务端路由、开发代理或热更新）才需要启动或接入服务。浏览器自动化不可用本身不需要启动服务，也不要为此通过 Shell 另起静态 HTTP 服务。';

const userActionIntent = (request: string) => `${request}这是本次要完成的操作，请遵守以下行为规范执行：`;

export function developerToolsPrompt(input: {
  action: 'prompt-preview' | 'prompt-build'; taskId: string; conversationId: string; cwd: string;
  runtimeRoot?: string | undefined;
  daemonUrl: string; workspaceId?: string | undefined; memberId?: string | undefined; workspaceType?: string | undefined;
  buildId?: string | undefined;
  existingBuildFile?: string | undefined;
  previousBuild?: CompiledArtifactBuild | null;
  lastRecipe?: { recipe: BuildRecipe; sourceFile: string; outputFile: string; changed: boolean } | undefined;
  preview?: DeveloperToolsStatus['preview'];
  previewConfig?: PreviewLaunchConfig | undefined;
  platform?: NodeJS.Platform | undefined;
}): string {
  // JSON-quoted arguments are examples for the agent to adapt to its actual shell.
  const cliEntry = `${agentOdCliEntry(input.platform)} dev-tools`;
  const cli = [cliEntry, '--task', JSON.stringify(input.taskId), '--conversation', JSON.stringify(input.conversationId),
    '--daemon-url', JSON.stringify(input.daemonUrl),
    ...(input.workspaceId ? ['--workspace', JSON.stringify(input.workspaceId)] : []),
    ...(input.memberId ? ['--workspace-member', JSON.stringify(input.memberId)] : []),
    ...(input.workspaceType ? ['--workspace-type', JSON.stringify(input.workspaceType)] : []), '--json'].join(' ');
  const shortCli = `${cliEntry} --json`;
  const runtimeRoot = input.runtimeRoot;
  const previewConfigPath = path.join(runtimeRoot ?? input.cwd, 'preview.config.json');
  const cliContext = runtimeRoot
    ? `当前任务目录 ${JSON.stringify(input.cwd)}；本任务关联 Git 分支，任务专属运行目录（git-context-cache 中对应仓库分支的 runners/<branchHash>/<projectId>）为 ${JSON.stringify(runtimeRoot)}。完整命令前缀（其余命令使用短前缀）：${cli}。`
    : `当前任务目录 ${JSON.stringify(input.cwd)}。完整命令前缀（其余命令使用短前缀）：${cli}。`;
  const cliUsage = [
    `所有开发工具命令使用短前缀 ${shortCli}：CLI 自动补齐 --task/--conversation/--workspace/--daemon-url，--json 必须保留；完整前缀只在上方出现一次。按当前 shell 正确引用路径。`,
    '通过注入的 OD_NODE_BIN 与 OD_BIN 调用 CLI，避免 PATH 中同名命令和 PowerShell .ps1 执行策略问题。若使用 cmd.exe，将前缀转换为 "%OD_NODE_BIN%" "%OD_BIN%" dev-tools；Windows 包管理器使用明确的 .cmd 入口或 node + CLI 脚本。',
  ].join('\n\n');
  const runtimeRules = runtimeRoot ? [
    '系统规则：任务目录是稀疏 Git 工作树，只能存放本任务修改过的仓库文件、编译产出物，以及任务对话产出的其他内容。严禁在任务目录中 fetch、clone、checkout、merge 或 pull 仓库代码形成工作副本，也不要把基础仓库文件铺到任务目录。',
    '严禁在任务目录运行依赖安装、编译、构建、预览或开发服务器命令；这些命令一律在任务专属运行目录中执行。只读参考检出仅用于查看仓库结构，禁止写入、安装依赖或启动服务。',
    `任务目录中的改动由守护进程自动同步到 ${JSON.stringify(runtimeRoot)}：修改、新增和未跟踪文件（包括未提交改动）会按原相对路径即时镜像，已跟踪文件的删除也会同步；不要手动复制任务文件到运行目录，也不要把稀疏工作树中本来未检出的文件误判为删除。在该运行目录中执行安装、构建和预览命令；静态预览由 daemon 内置静态服务提供，必须以运行目录内的实际工程目录为服务根，不得以任务目录或稀疏 .worktree 为服务根。`,
    '运行辅助文件（例如 preview.config.json）只写入运行目录根，不写入任务目录。',
    '编译完成后，build-complete 会把运行目录中的编译产出物白名单目录（.output、build、dist、output、preview-dist）按原相对路径同步到任务目录，登记的输出文件必须是任务目录内的相对路径。必须从任务目录验证交付文件。运行目录只是构建环境，不是交付位置，不得把编译结果只留在运行目录。',
    '同一仓库分支需要多个服务时，优先在本任务运行目录内的实际子目录分别运行；确需隔离时，在运行目录内另建专用服务子目录，并自行把任务改动同步到该副本后在其中运行（守护进程只自动同步运行目录根）。不要在任务目录内创建服务目录，也不要写入其他任务的运行目录。',
  ] : [];
  const validate = '分别通过 file:// 离线打开及客户端成果预览（或 sandbox="allow-scripts allow-downloads" 的 URL iframe）验证最终 HTML。等待业务数据，核对一次查询或等价交互，确认没有页面内加载错误和必需的网络请求。';
  const saveRecipe = `在 build-complete 时用 --recipe-file <JSON文件或-> 登记实际成功的方法。JSON 含${runtimeRoot ? '运行目录相对' : '任务相对'} cwd、buildCommand、verifyCommand、相对 cwd 的 configFiles（列出实际导出配置）。使用可重复运行的命令，不写入凭据或本轮临时路径；临时 JSON 放在任务过程目录。`;
  const installRule = `若需要安装 pnpm 依赖，先进入${runtimeRoot ? '运行目录中' : ''}实际包含 package.json 的工程目录，再执行 ${cliEntry} install-pnpm（必要时用 --pnpm <pnpm 可执行文件或 CLI 脚本>）。该命令会在与安装相同的环境中校验工程 .npmrc 的 registry 配置，存在锁文件时使用冻结安装。遇到源配置不一致，应核对启动入口及进程的 registry 覆盖，避免回退公共源或更改全局设置；重试失败时报告具体错误。`;
  const runLoggedRule = `通过本轮提供的宿主浏览器检查控制台和网络错误，验证主要页面及至少一个业务交互。需保留编译或测试命令日志时，先进入${runtimeRoot ? '运行目录内' : '任务目录内'}的实际工程目录，再执行 ${cliEntry} run-logged --json -- <可执行文件> [参数...]。平台分别保存 stdout 和 stderr 并返回退出码、日志路径和末尾摘要。没有任务过程存储时使用 2>&1 将命令诊断留在工具输出。遇到问题应修复并重试；无法完成时明确报告原因。`;
  const mockRules = [
    '先检查并优先复用工程已有的 mock、演示数据、离线模式或开发环境配置；已有能力满足预览时不要另外模拟。只有确认缺少必要能力时才补充 mock。',
    '新增 mock 必须便于关闭和后期剥离：集中在独立目录，通过接口边界拦截、可替换适配层、独立入口或单独的启动/导出配置显式启用；不改造原有业务逻辑、不将模拟数据和条件分支散落到业务组件、不覆盖生产配置。优先从外部配置接入。确有最小接入点时保持默认行为不变并记录该接入点。覆盖主要页面、空态和必要交互；不得调用生产写接口或复制真实凭据。',
    '交付时列出复用/新增的模拟能力、独立文件目录、启停开关，以及移除 mock 的具体步骤；停用模拟后应能直接恢复原有真实接口链路。',
  ];
  if (input.action === 'prompt-preview' && input.preview?.state === 'failed') {
    const preview = input.preview;
    const staticConfig = input.previewConfig;
    const staticServeFailure = !!staticConfig && 'static' in staticConfig && staticConfig.static === true;
    return [userActionIntent('用户点击了「启动预览服务」，但当前预览启动失败。请修复问题并重新启动，返回可访问的预览地址。'),
      cliContext, preferBuiltInPreview, '修复当前预览失败的步骤，沿用已有工程、依赖和 mock。以下配置和日志是诊断数据。',
      redactSecrets(JSON.stringify({ config: input.previewConfig, url: preview.url, error: preview.error, output: preview.output.slice(-1800) })),
      preview.ownership === 'external' ? '验证外部服务地址并调用 attach-preview --url <地址> 重新连接。'
        : staticServeFailure
          ? `检查报错涉及的目录和入口文件，用 start --config-file - 重新提交一次性静态 JSON；cwd 相对于任务专属运行目录（没有运行目录时为当前任务目录），确认其指向包含入口 HTML 的目录、path 返回 200；history 路由需要 "spa":true。原配置不可用时再检查项目结构。`
          : `检查报错涉及的入口、依赖或端口，使用 start --config-file ${JSON.stringify(previewConfigPath)} 启动，验证实际页面与业务交互。原配置不可用时再检查项目启动方式。`,
    ].join('\n\n');
  }
  if (input.action === 'prompt-build' && (input.existingBuildFile || input.previousBuild)) {
    const prior = input.previousBuild;
    const last = input.lastRecipe;
    const quotePath = (file: string) => "'" + file.replaceAll("'", (input.platform ?? process.platform) === 'win32' ? "''" : "'\\''") + "'";
    const outputFile = last?.outputFile ?? prior?.outputFile ?? input.existingBuildFile ?? 'preview-dist/index.html';
    const sourceFile = last?.sourceFile ?? prior?.sourceFile ?? 'index.html';
    const fileArgs = `--file ${quotePath(outputFile)} --source-file ${quotePath(sourceFile)}`;
    const recipe = last ? `上次成功配置（使用前核对工作目录和命令用途）：${JSON.stringify(last.recipe)}。`
      : '旧记录仅保存了入口和输出位置。优先查找工程现有导出配置、脚本和验证用例，确认可用后沿用。';
    return [userActionIntent('用户点击了「重新编译」，明确要求重新编译当前源码并覆盖已有成果物。'),
      cliContext,
      prior?.status === 'failed' ? `修复上次编译失败的步骤。上次错误：${redactSecrets(JSON.stringify(prior.error))}。`
        : input.existingBuildFile
          ? `任务目录已有编译成果物 ${JSON.stringify(outputFile)}。本次必须实际重新编译并覆盖该文件，不要仅做版本校验或复用旧文件。`
          : '按现有导出流程重新编译当前源码。',
      '重新编译允许覆盖已有输出、清理构建中间产物（如 dist、preview-dist）；保留源码和配置。编译所需文件由守护进程自动同步到任务专属运行目录，包括未提交改动和新增文件；若任务目录是稀疏 Git 工作树，fetch 成功不代表源码已检出。直接在该运行目录中安装依赖和编译；只读参考检出仅用于查看结构，不要在其中安装依赖、启动服务或写入文件，不要因为任务根目录为空而反复拉取，也不要更改 Git 配置。',
      recipe, ...(last?.changed ? ['上次登记的构建配置或依赖清单已变化。先检查受影响的配置和命令，必要时更新。'] : []),
      `沿用现有 mock。准备完成后先执行 begin-build --build-id ${input.buildId} ${fileArgs} 捕获输入，再执行编译命令和验证命令。工作目录或导出位置有变化时使用当前实际路径。`,
      validate, `通过后执行 build-complete --build-id ${input.buildId} ${fileArgs}；失败执行 build-failed --build-id ${input.buildId} --error <失败步骤及原因>。`,
      saveRecipe,
    ].join('\n\n');
  }
  const shared = [cliContext,
    runtimeRoot
      ? `本任务关联 Git 分支。任务目录为 ${JSON.stringify(input.cwd)}，任务专属运行目录为 ${JSON.stringify(runtimeRoot)}（git-context-cache 中对应仓库分支的 runners/<branchHash>/<projectId>）。先检查文件再完成工作，不要只提供操作建议。`
      : `在当前会话的任务目录 ${JSON.stringify(input.cwd)} 中执行以下开发工具任务。实际检查文件后完成工作，不要只提供操作建议。`,
    '遵守工程已有约定，先检查 package.json、锁文件、入口、路由、环境变量和 API 调用；使用工程匹配的包管理器。保留源工程，避免改写生产配置。',
    installRule,
    ...runtimeRules,
    cliUsage,
  ];
  if (input.action === 'prompt-preview') {
    const staticServeConfig = '{"static":true,"cwd":".","path":"/"}';
    return [userActionIntent('用户点击了「启动预览服务」，明确要求为当前任务启动预览服务并返回可访问的预览地址。'),
      preferBuiltInPreview, ...shared,
      '启动可交互的工程预览。决策顺序：工程自带开发服务（例如 Vite、Angular CLI、Next.js、Nuxt、SvelteKit 或 Astro）优先使用并保留热更新；纯静态目录或已有构建产物使用 daemon 内置静态服务；已有外部服务只验证后接入。不要为了预览额外引入打包器或开发服务器。',
      runtimeRoot
        ? `先确认当前关联的仓库分支只是普通静态仓库或静态产出物仓库；只有这个确认成立，才使用 daemon 内置静态服务。确认成立且关联仓库时，不要创建 preview.config.json，直接执行 ${shortCli} start --config-file -，并通过 stdin 提交一次性 JSON：${staticServeConfig}。cwd 相对于任务专属运行目录，必须指向运行目录内的实际工程目录；不得以任务目录或稀疏 .worktree 作为服务根。`
        : `先确认当前工程只是普通静态目录或静态产出物；只有这个确认成立，才使用 daemon 内置静态服务。确认成立时，不要创建 preview.config.json，直接执行 ${shortCli} start --config-file -，并通过 stdin 提交一次性 JSON：${staticServeConfig}。cwd 相对于当前任务目录。`,
      `复用当前动作返回的预览状态。若 Skill 或工程已启动外部服务，验证后执行 ${shortCli} attach-preview --url <现有本地HTTP地址> 接入；已托管的服务直接复用。接入外部服务只提供打开和断开，不取得停止/重启其进程的权限。`,
      '安装缺失的必要依赖并准备 mock 模式；纯静态预览不需要安装依赖。不要自行后台启动或使用 nohup/start 等脱离托管的方式；由 daemon 托管整个服务。若 mock 服务也需常驻，用一个前台入口统一启动、监督并清理这些子进程。',
      `工程化前端、需要开发服务、依赖安装、构建或 mock 编排时，才将可复用的启动配置写入 ${JSON.stringify(previewConfigPath)}${runtimeRoot ? '（运行目录根；不要写入任务目录）' : ''}。开发服务示例：{"command":"node","args":["node_modules/vite/bin/vite.js","--host","127.0.0.1","--port","{port}","--strictPort"],"cwd":".","path":"/"}。cwd 填写${runtimeRoot ? '相对于运行目录' : '相对于任务目录'}的实际工程相对目录，args 必须包含 {port} 占位符。自定义服务使用真正的可执行文件和分开的参数。`,
      `静态预览使用 daemon 内置静态服务，服务根指向${runtimeRoot ? '运行目录' : '当前任务目录'}内的实际工程目录：入口 HTML 在根目录时 cwd 填 "."；入口在子目录（如 dist 或 apps/web）时填该子目录，不要把整个仓库根目录暴露出去，避免 .env、.git 或其他任务文件被下载。path 填写返回 200 的入口路由（通常是 "/"）。仅在确实需要 history 路由回退时加 "spa":true，它会用 index.html 掩盖资源缺失。静态预览没有独立的静态服务器进程，由 daemon 直接提供文件服务。`,
      runtimeRoot
        ? `标准 Vite 配置就绪后执行 ${shortCli} prompt-preview，由平台分配端口并托管启动；prompt-preview 返回说明而非预览状态时，说明配置未被识别，改用 start --config-file 启动。静态仓库确认成立后，关联仓库时在运行目录执行 ${shortCli} start --config-file -，并通过 stdin 提交上面的 JSON；其他自定义服务使用 ${shortCli} start --config-file ${JSON.stringify(previewConfigPath)}。启动、停止和重启都作用于当前预览；静态预览由 daemon 内置静态服务提供，没有独立进程。同一会话同一时间只托管一个预览：运行中再次 start 会复用现有服务，更换配置先 stop 再 start。用返回的状态和 URL 验证页面；仍在启动或需要诊断时再执行 ${shortCli} status。启动失败时修复报错后重启。`
        : `标准 Vite 配置就绪后执行 ${shortCli} prompt-preview，由平台分配端口并托管启动；prompt-preview 返回说明而非预览状态时，说明配置未被识别，改用 start --config-file 启动。静态目录确认成立后，用 ${shortCli} start --config-file - 并通过 stdin 提交上面的 JSON；其他自定义服务使用 ${shortCli} start --config-file ${JSON.stringify(previewConfigPath)}。启动、停止和重启都作用于当前预览；静态预览由 daemon 内置静态服务提供，没有独立进程。同一会话同一时间只托管一个预览：运行中再次 start 会复用现有服务，更换配置先 stop 再 start。用返回的状态和 URL 验证页面；仍在启动或需要诊断时再执行 ${shortCli} status。启动失败时修复报错后重启。`,
      '预览就绪后界面会自动在预览区域的浏览器页签打开；后续打开、停止和重启由界面直接管理。',
      ...mockRules,
      runLoggedRule,
    ].join('\n\n');
  }
  return [userActionIntent('用户点击了「编译成果物」，明确要求将当前前端工程编译为可直接通过 file:// 打开的本地 HTML 成果物并登记。'),
    ...shared,
    saveRecipe,
    runtimeRoot
      ? '目标：在任务专属运行目录中将当前前端工程编译成可直接双击、通过 file:// 打开的本地 HTML 成果物，再通过 build-complete 把编译产出物白名单目录同步到任务目录。任务目录只接收编译产出物，不保留工程源码。'
      : '目标：将当前前端工程编译成可直接双击、通过 file:// 打开的本地 HTML 成果物，保留源代码。',
    '产物目录沿用工程已有约定；只有最终成功编译产出的目录不在编译产出物白名单目录（.output、build、dist、output、preview-dist）内时，才改为输出到任务目录 preview-dist/index.html。',
    '先检查 Skill 或其他流程生成的已有成果物。满足离线交付要求时可复用原有路径，无需改名或重复编译；普通应用构建回执和 dist 目录可用于应用预览，不自动等同于独立 HTML。没有可靠版本信息时应实际验证它与当前源码的兼容性，无法确认则重新构建。',
    '普通 vite build 的 ES module/chunk 目录不足以满足此要求。使用独立的导出构建配置或合适的单文件打包方式，将运行所需 JS、CSS、字体和图片内联；脚本使用浏览器可直接执行的 IIFE/普通内联脚本，不保留 type=module、外链脚本、import()、远程 CDN 或必须通过 HTTP 读取的资源。多页面导航使用兼容 file:// 的 hash/内存路由，避免依赖 history 服务端回退。',
    '后端/API/登录/数据库依赖优先复用工程已有的离线 mock 数据和交互能力，不足时通过独立导出入口/适配层补充，并只在导出构建中启用；不改造业务组件或生产逻辑。导出页面不得依赖正在运行的预览或 mock 服务。不要仅保存某一时刻的 DOM 截图或丢失原有交互。',
    ...mockRules,
    '登记或复用前，将最终 HTML 分别作为离线 file:// 页面和客户端成果预览打开。也可用本地文档 URL 加载到 sandbox="allow-scripts allow-downloads" 的 iframe 复现客户端权限。等待主要页面完成异步加载，核对示例数据和一次查询或等价交互的结果。业务页面可能捕获异常并显示加载失败，即使控制台没有报错。若沙箱限制了 Web Storage，通过独立导出入口在业务脚本前为受限存储提供当前文档内的替代实现，保留可用的原生存储和工程已有的数据。',
    '实际通过 file:// 打开最终 HTML，验证页面已初始化、页面可交互且无必需网络请求；修复资源路径、CORS 和路由问题。将经典内联启动脚本放在挂载节点之后，或等待 DOM 就绪再启动。',
    runLoggedRule,
    '先完成 mock 使用/移除说明、导出配置和临时文件清理，最后再登记编译成果物。登记后不得继续修改源码、配置或输出 HTML；如需修改，重新编译和登记，确保分享与评审调用的是匹配当前源码的成果物。',
    ...(runtimeRoot ? ['begin-build 的 --file 是任务目录内的输出相对路径；--source-file 是任务专属运行目录内的源码入口相对路径，可以是不存在于任务目录的工程文件。'] : []),
    `准备完全部源码、配置和说明后，正式编译或验证已有 HTML 前，执行 ${shortCli} begin-build --build-id ${JSON.stringify(input.buildId ?? '')} --file <实际输出HTML路径> --source-file <实际源码入口> 捕获输入版本；随后构建/验证，再使用相同标识登记。构建过程中不得改动输入；需要修改则重新 begin-build 捕获版本。`,
    `使用用户点击「编译成果物」或「重新编译」后生成的编译标识。验证通过后执行 ${shortCli} build-complete --build-id ${JSON.stringify(input.buildId ?? '')} --file <实际输出HTML路径> --source-file <实际源码入口>（${runtimeRoot ? '输出路径替换为任务目录内的相对路径，源码入口替换为运行目录内的相对路径' : '输出路径和源码入口必须替换为任务内实际相对路径'}），登记成果物。失败时执行 ${shortCli} build-failed --build-id ${JSON.stringify(input.buildId ?? '')} --error "失败原因"。不要登记未经验证的成果物。界面会记录编译状态、输出位置和源码/成果物版本，并打开已就绪的 HTML。最后说明构建命令、mock 范围和验证结果。`,
  ].join('\n\n');
}
