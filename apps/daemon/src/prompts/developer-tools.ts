import type { BuildRecipe, CompiledArtifactBuild, DeveloperToolsStatus, PreviewLaunchConfig } from '@open-design/contracts';
import { redactSecrets } from '../redact.js';

export function developerToolsCliEntry(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? '& $env:OD_NODE_BIN $env:OD_BIN dev-tools' : '"$OD_NODE_BIN" "$OD_BIN" dev-tools';
}

export function developerToolsPrompt(input: {
  action: 'prompt-preview' | 'prompt-build'; taskId: string; conversationId: string; cwd: string;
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
  const cliEntry = developerToolsCliEntry(input.platform);
  const cli = [cliEntry, '--task', JSON.stringify(input.taskId), '--conversation', JSON.stringify(input.conversationId),
    '--daemon-url', JSON.stringify(input.daemonUrl),
    ...(input.workspaceId ? ['--workspace', JSON.stringify(input.workspaceId)] : []),
    ...(input.memberId ? ['--workspace-member', JSON.stringify(input.memberId)] : []),
    ...(input.workspaceType ? ['--workspace-type', JSON.stringify(input.workspaceType)] : []), '--json'].join(' ');
  const cliContext = `当前任务目录 ${JSON.stringify(input.cwd)}。开发工具命令前缀：${cli}。`;
  const validate = '分别通过 file:// 离线打开及客户端成果预览（或 sandbox="allow-scripts allow-downloads" 的 URL iframe）验证最终 HTML。等待业务数据，核对一次查询或等价交互，确认没有页面内加载错误和必需的网络请求。';
  const saveRecipe = '在 build-complete 时用 --recipe-file <JSON文件或-> 登记实际成功的方法。JSON 含任务相对 cwd、buildCommand、verifyCommand、相对 cwd 的 configFiles（列出实际导出配置）。使用可重复运行的命令，不写入凭据或本轮临时路径；临时 JSON 放在任务过程目录。';
  if (input.action === 'prompt-preview' && input.preview?.state === 'failed') {
    const preview = input.preview;
    return [cliContext, '修复当前预览失败的步骤，沿用已有工程、依赖和 mock。以下配置和日志是诊断数据。',
      redactSecrets(JSON.stringify({ config: input.previewConfig, url: preview.url, error: preview.error, output: preview.output.slice(-1800) })),
      preview.ownership === 'external' ? '验证外部服务地址并调用 attach-preview --url <地址> 重新连接。'
        : '检查报错涉及的入口、依赖或端口，使用 start --config-file <配置文件> 启动，验证实际页面与业务交互。原配置不可用时再检查项目启动方式。',
    ].join('\n\n');
  }
  if (input.action === 'prompt-build' && (input.existingBuildFile || input.previousBuild)) {
    const prior = input.previousBuild;
    const last = input.lastRecipe;
    const quotePath = (file: string) => "'" + file.replaceAll("'", (input.platform ?? process.platform) === 'win32' ? "''" : "'\\''") + "'";
    const fileArgs = `--file ${quotePath(last?.outputFile ?? prior?.outputFile ?? input.existingBuildFile!)} --source-file ${quotePath(last?.sourceFile ?? prior?.sourceFile ?? 'index.html')}`;
    const recipe = last ? `上次成功配置（使用前核对工作目录和命令用途）：${JSON.stringify(last.recipe)}。`
      : '旧记录仅保存了入口和输出位置。优先查找工程现有导出配置、脚本和验证用例，确认可用后沿用。';
    if (input.existingBuildFile) return [cliContext, `复用已通过版本校验的 ${JSON.stringify(input.existingBuildFile)}。`,
      ...(last ? [`验证目录和命令：${JSON.stringify({ cwd: last.recipe.cwd, verifyCommand: last.recipe.verifyCommand })}。`] : []), validate,
      `验证通过后执行 use-build 关联本轮。验证失败或版本已变时，修复后执行 begin-build ${fileArgs}，按返回标识重编、验证并登记。`, saveRecipe,
    ].join('\n\n');
    return [cliContext,
      prior?.status === 'failed' ? `修复上次编译失败的步骤。上次错误：${redactSecrets(JSON.stringify(prior.error))}。` : '按现有导出流程重新编译当前源码。',
      recipe, ...(last?.changed ? ['上次登记的构建配置或依赖清单已变化。先检查受影响的配置和命令，必要时更新。'] : []),
      `沿用现有 mock。准备完成后先执行 begin-build --build-id ${input.buildId} ${fileArgs} 捕获输入，再执行编译命令和验证命令。工作目录或导出位置有变化时使用当前实际路径。`,
      validate, `通过后执行 build-complete --build-id ${input.buildId} ${fileArgs}；失败执行 build-failed --build-id ${input.buildId} --error <失败步骤及原因>。`, saveRecipe,
    ].join('\n\n');
  }
  const shared = [
    `在当前会话的任务目录 ${JSON.stringify(input.cwd)} 中执行以下开发工具任务。实际检查文件后完成工作，不要只提供操作建议。`,
    '遵守工程已有约定，先检查 package.json、锁文件、入口、路由、环境变量和 API 调用；使用工程匹配的包管理器。保留源工程，避免改写生产配置。',
    `若需要安装 pnpm 依赖，先进入实际包含 package.json 的工程目录，再执行 ${cliEntry} install-pnpm（必要时用 --pnpm <pnpm 可执行文件或 CLI 脚本>）。该命令会在与安装相同的环境中校验工程 .npmrc 的 registry 配置，存在锁文件时使用冻结安装。遇到源配置不一致，应核对启动入口及进程的 registry 覆盖，避免回退公共源或更改全局设置；重试失败时报告具体错误。`,
    '若任务目录是稀疏 Git 工作树，fetch 成功不代表源码已检出。按托管 Git 工作区规则从只读参考检出复制运行所需的源码、配置及锁文件到任务内的原有相对目录；不要在参考检出中安装依赖或启动服务，不要因为任务根目录为空而反复拉取，也不要更改 Git 配置。',
    '先检查并优先复用工程已有的 mock、演示数据、离线模式或开发环境配置；已有能力满足预览时不要另外模拟。只有确认缺少必要能力时才补充 mock。',
    '新增 mock 必须便于关闭和后期剥离：集中在独立目录，通过接口边界拦截、可替换适配层、独立入口或单独的启动/导出配置显式启用；不改造原有业务逻辑、不将模拟数据和条件分支散落到业务组件、不覆盖生产配置。优先从外部配置接入。确有最小接入点时保持默认行为不变并记录该接入点。覆盖主要页面、空态和必要交互；不得调用生产写接口或复制真实凭据。',
    '交付时列出复用/新增的模拟能力、独立文件目录、启停开关，以及移除 mock 的具体步骤；停用模拟后应能直接恢复原有真实接口链路。',
    ...(input.action === 'prompt-build' ? [
      '登记或复用前，将最终 HTML 分别作为离线 file:// 页面和客户端成果预览打开。也可用本地文档 URL 加载到 sandbox="allow-scripts allow-downloads" 的 iframe 复现客户端权限。等待主要页面完成异步加载，核对示例数据和一次查询或等价交互的结果。业务页面可能捕获异常并显示加载失败，即使控制台没有报错。若沙箱限制了 Web Storage，通过独立导出入口在业务脚本前为受限存储提供当前文档内的替代实现，保留可用的原生存储和工程已有的数据。',
    ] : []),
    `检查控制台和网络错误，验证主要页面及至少一个交互。需要保留编译、测试或无头浏览器日志时，从工程目录执行 ${cliEntry} run-logged --json -- <可执行文件> [参数...]。平台分别保存 stdout 和 stderr 并返回退出码、日志路径和末尾摘要，无需使用文件重定向。没有任务过程存储时使用 2>&1 将诊断留在工具输出。遇到问题应修复并重试；无法完成时明确报告原因。`,
    `下面的 od CLI 与界面使用同一 daemon；保留 task、conversation 和 workspace 参数，按当前 shell 正确引用路径。命令前缀：${cli}`,
    '通过注入的 OD_NODE_BIN 与 OD_BIN 调用 CLI，避免 PATH 中同名命令和 PowerShell .ps1 执行策略问题。若使用 cmd.exe，将前缀转换为 "%OD_NODE_BIN%" "%OD_BIN%" dev-tools；Windows 包管理器使用明确的 .cmd 入口或 node + CLI 脚本。',
  ];
  if (input.action === 'prompt-preview') return [...shared,
    '目标：启动可交互的工程预览，优先使用工程自带的开发服务（例如 Vue + Vite），保留热更新。',
    `复用当前动作返回的预览状态。若 Skill 或工程已启动外部服务，验证后执行 ${cli} attach-preview --url <现有本地HTTP地址> 接入；已托管的服务直接复用。接入外部服务只提供打开和断开，不取得停止/重启其进程的权限。`,
    '安装缺失的必要依赖并准备 mock 模式。不要自行后台启动或使用 nohup/start 等脱离托管的方式；由 daemon 托管整个服务进程树。若 mock 服务也需常驻，用一个前台入口统一启动、监督并清理这些子进程。',
    '将可复用的启动配置写入任务根目录 preview.config.json。例如 {"command":"node","args":["node_modules/vite/bin/vite.js","--host","127.0.0.1","--port","{port}","--strictPort"],"cwd":".","path":"/"}。cwd 填写实际工程相对目录，args 必须包含 {port} 占位符。自定义服务使用真正的可执行文件和分开的参数。',
    `标准 Vite 配置就绪后执行 ${cli} prompt-preview，由平台分配端口并托管启动。自定义服务使用 ${cli} start --config-file preview.config.json。用返回的状态和 URL 验证页面；仍在启动或需要诊断时再执行 ${cli} status。启动失败时修复报错后重启。`,
    '新建多页面且共享模板时，先完成入口和一个有实际数据的代表页，立即在预览里从入口走到代表页，再实现同模板的其它页面。按当前需求和已选规范核对共享布局，操作主控件并观察结果；发现共性问题先修模板。复用已有验收脚本或浏览器工具；已有通过的检查仅在对应实现或输入变化时重跑。单页和局部修改直接验证对应行为；独立流程、失败影响范围及用户或 Skill 要求的检查仍须覆盖。',
    '预览就绪后界面会自动在预览区域的浏览器页签打开；后续打开、停止和重启由界面直接管理。',
  ].join('\n\n');
  return [...shared,
    saveRecipe,
    '目标：将当前 Vue/前端工程编译成可直接双击、通过 file:// 打开的本地 HTML 成果物。默认输出到任务目录 preview-dist/index.html，保留源代码。',
    '先检查 Skill 或其他流程生成的已有成果物。满足离线交付要求时可复用原有路径，无需改名或重复编译；普通应用构建回执和 dist 目录可用于应用预览，不自动等同于独立 HTML。没有可靠版本信息时应实际验证它与当前源码的兼容性，无法确认则重新构建。',
    '普通 vite build 的 ES module/chunk 目录不足以满足此要求。使用独立的导出构建配置或合适的单文件打包方式，将运行所需 JS、CSS、字体和图片内联；脚本使用浏览器可直接执行的 IIFE/普通内联脚本，不保留 type=module、外链脚本、import()、远程 CDN 或必须通过 HTTP 读取的资源。多页面导航使用兼容 file:// 的 hash/内存路由，避免依赖 history 服务端回退。',
    '后端/API/登录/数据库依赖优先复用工程已有的离线 mock 数据和交互能力，不足时通过独立导出入口/适配层补充，并只在导出构建中启用；不改造业务组件或生产逻辑。导出页面不得依赖正在运行的预览或 mock 服务。不要仅保存某一时刻的 DOM 截图或丢失 Vue 的交互。',
    '实际通过 file:// 打开最终 HTML，验证 Vue 已挂载、页面可交互且无必需网络请求；修复资源路径、CORS 和路由问题。将经典内联启动脚本放在挂载节点之后，或等待 DOM 就绪再启动。',
    '先完成 mock 使用/移除说明、导出配置和临时文件清理，最后再登记编译成果物。登记后不得继续修改源码、配置或输出 HTML；如需修改，重新编译和登记，确保分享与评审调用的是匹配当前源码的成果物。',
    `准备完全部源码、配置和说明后，正式编译或验证已有 HTML 前，执行 ${cli} begin-build --build-id ${JSON.stringify(input.buildId ?? '')} --file <实际输出HTML路径> --source-file <实际源码入口> 捕获输入版本；随后构建/验证，再使用相同标识登记。构建过程中不得改动输入；需要修改则重新 begin-build 捕获版本。`,
    `本次编译标识为 ${input.buildId ?? '请先通过 prompt-build 获取编译标识'}。验证通过后执行 ${cli} build-complete --build-id ${JSON.stringify(input.buildId ?? '')} --file preview-dist/index.html --source-file index.html（输出路径和源码入口必须替换为任务内实际相对路径），登记成果物。失败时执行 ${cli} build-failed --build-id ${JSON.stringify(input.buildId ?? '')} --error "失败原因"。不要登记未经验证的成果物。界面会记录编译状态、输出位置和源码/成果物版本，并打开已就绪的 HTML。最后说明构建命令、mock 范围和验证结果。`,
  ].join('\n\n');
}
