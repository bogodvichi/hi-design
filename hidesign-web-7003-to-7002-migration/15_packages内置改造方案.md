# `packages` / `assets` 内置改造方案（7002 已执行）

## 1. 背景与目标

改造前 7002 后端从**仓库外**引用两类资源：

| 资源 | 改造前位置 | 引用方 |
| --- | --- | --- |
| `packages`（contracts / components / preview-comments） | `D:\platform\packages` | `app/utils/*.ts`、`app/controller/api/comment.js`、`app/controller/api/share_link.js`、`app/utils/workspace-access.js` |
| 静态资源（升级页 hero 图、Axure 原型播放器） | `D:\platform\apps\web\public` | `app/utils/preview-template.ts`、`app/utils/workspace-overview-review-manuscript.ts` |

问题：后端代码依赖同盘其他目录，`hidesign-web` 无法独立部署、备份、迁移；换盘或换机即失效。

目标：**后端不引用 `hidesign-web` 之外的任何东西**，`packages` 与 `assets` 都落在 `hidesign-web` 自己的根目录里。

## 2. 改造前后对比

| 项 | 改造前 | 改造后 |
| --- | --- | --- |
| `packages` 位置 | `D:\platform\packages`（外部） | `D:\platform\hidesign-web\packages`（22 文件） |
| 静态资源位置 | `D:\platform\apps\web\public`（外部） | `D:\platform\hidesign-web\assets`（3 文件） |
| `app/utils/*.ts` 引用写法 | `../../../packages/...`（越出根目录） | `../../packages/...`（落在根目录内） |
| `app/controller/api/*.js` 引用写法 | `../../../../packages/...`（越出根目录） | `../../../packages/...`（落在根目录内） |
| 越出根目录的引用 | 34 处 | **0 处** |
| 指向 `platform\packages` / `platform\apps` 的绝对路径 | 存在 | **0 处**（全仓 125 个代码/配置/脚本/测试文件扫描） |

## 3. 7002 已执行的改造步骤

### 3.1 备份

```
D:\platform\hidesign-web-backup-packages-move\app\utils
D:\platform\hidesign-web-backup-packages-move\app\controller\api
```

覆盖全部 12 个被改写文件所在目录。

### 3.2 内置资源

```bat
robocopy D:\platform\packages            D:\platform\hidesign-web\packages /E
robocopy D:\platform\apps\web\public     D:\platform\hidesign-web\assets   /E
```

结果：`packages` 22 文件、`assets` 3 文件，逐文件 MD5 校验 `src=22 dst=22 diffs=0`、`src=3 dst=3 diffs=0`。

### 3.3 改写引用前缀

规则：把每个文件里 `(?:\.\./)+packages/` 改成指向根目录的 `(?:\.\./){层数}packages/`，`(?:\.\./)+apps/web/public/` 改成 `(?:\.\./){层数}assets/`，其中"层数"= 文件所在目录相对仓库根的段数（`app` 根 = 1，`app/utils` = 2，`app/controller/api` = 3）。

范围：`app/**`，跳过 `app/public`、`app/data`、`app/node_modules`。

结果：**12 个文件 / 34 处**（`packages` 32 处 + `assets` 2 处）。

### 3.4 引用分布（12 文件 / 34 处）

| 文件 | `packages/` | `assets/` |
| --- | --- | --- |
| `app/controller/api/comment.js` | 1 | 0 |
| `app/controller/api/share_link.js` | 1 | 0 |
| `app/utils/preview-template.ts` | 8 | 1 |
| `app/utils/share-preview-comments.ts` | 7 | 0 |
| `app/utils/workspace-access.js` | 1 | 0 |
| `app/utils/workspace-library.ts` | 2 | 0 |
| `app/utils/workspace-overview-review-archive.ts` | 1 | 0 |
| `app/utils/workspace-overview-review-manuscript.ts` | 1 | 1 |
| `app/utils/workspace-overview-review-navigation.ts` | 2 | 0 |
| `app/utils/workspace-overview-share.ts` | 4 | 0 |
| `app/utils/workspace-overview.ts` | 3 | 0 |
| `app/utils/workspace-task-files.ts` | 1 | 0 |
| 合计 | 32 | 2 |

### 3.5 未改动的文件

| 文件 | 原因 |
| --- | --- |
| `app/data/preview_template.html` | 只有注释里出现 `apps/web/src/...`，不是运行时引用 |
| `app/controller/api/comment.js.bak.20261221` | 旧备份，不被加载 |
| `app/public/webresources/projects/*` | 用户分享产物，不属于后端代码 |

## 4. 校验方法与实测结果

### 4.1 引用解析校验（核心）

把 `app/**` 下每个 `.js` / `.ts` 里出现的相对 `packages/`、`assets/` 引用实际解析成绝对路径，检查两件事：文件存在、且不越出 7002 根目录。

```bat
node -e "const fs=require('fs'),p=require('path');const root=process.cwd();const walk=(d,a)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);if(e.isDirectory()){if(['public','data','node_modules'].indexOf(e.name)===-1)walk(f,a);}else if(/\.(js|ts)$/.test(e.name))a.push(f);}return a;};let ok=0,miss=0,ext=0;for(const f of walk('app',[])){const t=fs.readFileSync(f,'utf8');const re=/(?:\.\.\/)+(?:packages|assets)\/[A-Za-z0-9._\/-]+/g;let m;while((m=re.exec(t))){const abs=p.resolve(p.dirname(f),m[0]);const inside=abs.indexOf(root+p.sep)===0;if(fs.existsSync(abs)===false){miss++;console.log('MISS',f,m[0]);}else if(inside===false){ext++;console.log('EXT',f,m[0]);}else ok++;}}console.log('RESULT ok',ok,'miss',miss,'ext',ext);"
```

实测（2026-12-22 复核）：

```
RESULT ok 34 miss 0 ext 0
```

### 4.2 绝对路径扫描

全仓 125 个代码 / 配置 / 脚本 / 测试文件扫描 `platform\packages`、`platform\apps`：

```
hits=0
```

### 4.3 越级引用扫描

`findstr /s /c:"../../../../" app\*.*` 命中 296 行，**全部**落在：

- `app\public\webresources\projects\*`（用户分享产物里的第三方打包文件）
- `app\controller\api\comment.js.bak.20261221`（旧备份，不加载）

后端源码（`app/utils`、`app/controller`、`app/*.js`）**零命中**。

### 4.4 模块加载校验

- 10 个 `app/utils` 模块 + `comment.js` + `share_link.js` 全部 `require` 成功（`ok=10 fail=0`）。
- `readPreviewTemplate(undefined, { liveReview: true })` 渲染成功：`len=215448 sidebar=true login=true`，无 `ENOENT`。

### 4.5 服务级冒烟

| 项 | 结果 |
| --- | --- |
| 端口 7002 | `LISTENING`（PID 21840，2026-12-22 复核） |
| `GET /hdw/api/test` | `200` `{"code":0,"msg":"SUCCESS",...}` |
| `run/` | 生成 4 个 worker timing + `router.json` + `agent_config.json` |
| 日志（4 文件） | `Cannot find module` = 0，`module not found` = 0，`error` = 0 |

## 5. 重启方式与结果

7002 只用下面两条路径停启，**不要**用 7003 的标题或脚本：

```bat
:: 停（egg-scripts stop --title=egg-server-hidesign-web）
stop.bat

:: 启（计划任务）
schtasks /run /tn "\hdw7002-start"
```

结果：master PID 34420 停止 → 端口释放 → 计划任务拉起 → 4 worker 正常，`/hdw/api/test` 200。

## 6. 本地源码同步情况

本地 `E:\workspace\proj\iris\hi-design-dev\hidesign-web` 已同步同一套做法：

| 项 | 状态 |
| --- | --- |
| `hidesign-web/packages` | 19 文件（未纳入 git，untracked） |
| `hidesign-web/assets` | 3 文件（未纳入 git，untracked） |
| `.eslintignore` | 新增 `assets/` |
| `app/**` 引用 | 12 文件 / 34 处，分布与服务器**完全一致** |
| 校验 | `node .tmp\verify-package-paths.mjs hidesign-web` → `checked=59 errors=0` |

本地 5 个测试文件也被同步改写。测试里的 `packages/` 字符串是**自定义 `require` 的模块 id**（必须与被测模块的 specifier 一致），真实文件通过 `new URL('packages/...', root)` 解析到 `hidesign-web/packages`，不是越界引用。

## 7. 漂移说明（部署必须以服务器为准）

本地仓库与服务器 7002 的 `packages` / `assets` **不是同一份内容**，差异已逐项实测：

| 差异 | 细节 | 影响 |
| --- | --- | --- |
| 文件数 | 本地 19，服务器 22 | 服务器多 `components/src/dialog-chrome.css`、`preview-comments/src/collection-anchor.ts`、`preview-comments/src/recorder.ts`；**7002 的 `app` 代码不引用这 3 个文件**（`findstr` 零命中），是整目录复制带入的冗余 |
| 换行符 | 本地 CRLF，服务器 LF | 语义等价。LF 归一化后本地 18/19 个 `packages` 文件 + 3/3 个 `assets` 文件与服务器 MD5 完全一致 |
| **真实内容差异** | `packages/contracts/src/api/workspace-library.ts`：服务器 `830ff138089dc908279c3cc30aa17c33`，本地 LF 归一化 `7f79492b36468cfe1635fd19998f7b63`（本地多 `taskId?: string`） | **会改变行为**，不能用本地版本部署 |

结论：**部署与镜像一律以服务器 `D:\platform\hidesign-web` 根目录为准**，不要用本地仓库的 `hidesign-web/packages`。本地源码只用于阅读与开发。

## 8. 外部目录保留说明

`D:\platform\packages` 与 `D:\platform\apps` **保留未删**：

- 7002 已无任何代码引用它们，保留不影响运行。
- 保留可作为一次性回滚兜底。
- 建议 7002 与 7003 都验证自包含后，再统一归档或删除；删除前必须再跑一次 4.1 的解析校验确认 `ext=0`。

## 9. 7003 照做方式（比 7002 更简单）

7003 **不需要重写任何路径**：

- 7002 的 24 个代码文件已是内置改造后的版本，相对前缀直接指向自身根目录。
- 7003 的 `app` 目录结构与 7002 同构（`controller` / `data` / `public` / `utils`），文件所处层级完全相同。
- 因此从 `D:\platform\hidesign-web` 原样复制代码 + `packages` + `assets` 到 `E:\platform\hidesign-web-offical` 即可，引用自动解析到 7003 自己的根目录。

具体命令见 `12_配置与部署调整.md` 第 2、3 节；复制后用第 4.1 节的脚本在 7003 目录里再跑一次，预期 `RESULT ok 34 miss 0 ext 0`。

## 10. 回滚方法（7002）

```bat
:: 还原被改写的 12 个文件
robocopy D:\platform\hidesign-web-backup-packages-move\app\utils          D:\platform\hidesign-web\app\utils          /E
robocopy D:\platform\hidesign-web-backup-packages-move\app\controller\api D:\platform\hidesign-web\app\controller\api /E

:: 重启
stop.bat
schtasks /run /tn "\hdw7002-start"
```

回滚后代码重新引用 `D:\platform\packages` 与 `D:\platform\apps\web\public`，所以这两个外部目录必须仍然存在。`D:\platform\hidesign-web\packages` 与 `assets` 可以保留（无引用，不影响）。
