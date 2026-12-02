import { notifyToast } from './toast-context';
import { useT } from '../i18n';
import { userFacingError } from '../utils/userFacingError';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import styles from './ReviewAddModal.module.css';
import { CustomSelect } from './CustomSelect';
import { exportProjectAsAxureZip } from '../runtime/axure-export';
import { exportProjectAsHtmlReviewZip } from '../runtime/uedro-html-review-export';
import { getProject } from '../state/projects';
import { getStoredUserInfo, getStoredUsername } from '../auth/auth';
import { randomUUID } from '../utils/uuid';
import { openExternalUrl } from '../providers/registry';
import { HTML_REVIEW_TYPE, buildHtmlReviewUrl, buildManuscriptPreviewUrl } from './reviewMeta';
import { resolveUedroLaunchUrl } from './uedroLaunch';
import {
  isWorkspaceOverviewReviewType, overviewReviewUsesSingleFile,
  workspaceOverviewReviewApiPath,
  UEDRO_CREATE_REVIEW_API_PATH, UEDRO_REPLACE_MANUSCRIPT_API_PATH, type UedroOverviewReviewSource,
  type WorkspaceCollabContext, type WorkspaceOverviewResponse, type WorkspaceOverviewReviewBinding, type WorkspaceOverviewReviewRequest,
  type WorkspaceOverviewReviewUpdateRequest,
} from '@open-design/contracts';
import { workspaceProjectHeaders } from '../collab/workspace-identity';
import { projectWorkspaceContext } from '../collab/useProjectWorkspaceScope';
import { PersonPicker, type Person } from './PersonPicker';
import { DEFAULT_HTML_REVIEW_H5_SIZE, HTML_REVIEW_H5_SIZES, appendHtmlReviewUploadFields, type HtmlReviewCarrierType } from './uedroHtmlUpload';
import { loadOverview, overviewReviewFileOptions } from './workspace-overview-api';

/**
 * 发起评审 Modal：在羽点（uedro）上发起一条真实评审。
 *
 * 对齐羽点原站"发起评审"表单，支持两种评审类型：
 *   - 项目评审（reviewModel=1）：选项目 → 选评审名称模板 → 子类型 → 人员 → 上传稿件 → 提交
 *   - IRDMS 项目总览评审：按关联编号选中项目，手动输入评审名称
 *   - 部门评审（reviewModel=2）：直接输入评审名称 → 子类型 → 人员 → 上传稿件 → 提交
 *
 * 数据流（全部走 daemon 透传路由，见 apps/daemon/src/routes/hik/_routes/uedro.ts）：
 *   - POST /api/hik/uedro/projectList   项目名称 autocomplete（项目模式）
 *   - POST /api/hik/uedro/reviewName    项目对应的评审名称模板（项目模式）
 *   - POST /api/hik/uedro/userList      人员 autocomplete（组长/作者/评委/抄送）
 *   - POST /api/hik/uedro/uploadManuscript  评审稿上传（multipart），拿 manuscriptId
 *   - POST /api/hik/uedro/reviewAddition    提交评审
 *
 * 提交体对齐原站 `review/v1/addition`：
 *   reviewName / description / reviewType / preReviewEndTime / reviewerMain[] /
 *   author[] / reviewers[] / coreReviewers[] / copyPersons[] / manuscriptId /
 *   reviewModel / projectId / projManager / projName（部门模式缺后三者）。
 *
 * 原站前置校验：核心评委不得与评审组长同名；评审稿 reviewType 必须与子类型一致。
 * 本表单额外校验：作者不得与评审组长相同。
 * 上游响应 {code:'0'} 视为成功。
 *
 * 评审模式（radio，默认"新建评审"）：
 *   - 新建评审：走 uploadManuscript → reviewAddition；成功后调项目
 *     PUT /api/projects/:id/uedro-review 在云端保存评审 ID，成功后关闭 Modal。
 *   - 更新评审稿：只换稿件，不动人员信息 —— reUploadManuscript（上传阶段，
 *     带当前 manuscriptId）→ reUploadConfirm。人员/抄送区域整体隐藏。
 *   - 更新评审信息：只改核心评委 / 团队评委 / 评审备注 / 抄送人员，其余字段
 *     全部禁用；提交走 POST /api/hik/uedro/reviewEdit，不碰稿件。
 *   两个更新模式都要求当前任务或成果总览已绑定且评审单真实存在：打开时先读绑定，
 *   再查询 GET /api/hik/uedro/reviewOne（
 *   上游 oneByReviewId），data === null / ok:false 视为不存在 → 默认新建评审并
 *   禁用两个更新模式的单选。存在时自动切"更新评审信息"并用 reviewRepeat 回填；
 *   repeat 取不到人员时只能"更新评审稿"（避免用空数组覆盖远端评委）。
 *   注意绑定值必须是**评审 id**（reviewAddition 返回的 data），不是稿件 id。
 *   注意"更新评审信息"的 reviewEdit 不要与"更新评审稿"的
 *   reUploadManuscript / reUploadConfirm 混用。
 */

/** 评审子类型选项（对齐羽点：1 交互 / 2 视觉 / 3 文稿 / 4 表格 / 11 Pixso-Handoff / 12 html）。 */
const REVIEW_SUBTYPES: { value: string; label: string }[] = [
  { value: '1', label: '交互评审' },
  { value: '2', label: '视觉评审' },
  { value: '3', label: '文稿评审' },
  { value: '4', label: '表格评审' },
  { value: '11', label: 'Pixso-Handoff' },
  { value: HTML_REVIEW_TYPE, label: 'html评审' },
];

/** 评审子类型的展示名（更新模式只读展示已有类型）。 */
function subtypeLabelOf(value: string): string {
  return REVIEW_SUBTYPES.find((s) => s.value === value)?.label ?? value;
}

/** 作者与评审组长重复时的提示文案（显示在评审组长字段下）。 */
const AUTHOR_LEADER_DUP_MSG = '评审组长不能与作者相同';

/** 作者与评审组长是否重复（按 id 或姓名匹配）。 */
function findAuthorLeaderDup(author: Person[], mainjudge: Person[]): Person | undefined {
  const mainIds = new Set(mainjudge.map((p) => p.id).filter(Boolean));
  const mainNames = new Set(mainjudge.map((p) => p.name));
  return author.find((p) => mainNames.has(p.name) || mainIds.has(p.id));
}

/** 评审子类型对应的稿件提示（对齐原站 uploadDrag 的 drag_text）。 */
const SUBTYPE_UPLOAD_HINT: Record<string, string> = {
  '1': '请上传交互评审文件的 zip、rar 包，小于 100MB',
  '2': '请上传视觉评审文件的 zip、rar 包，小于 100MB',
  '3': '请上传 pdf、word 格式的评审文件，小于 100MB',
  '4': '请上传 .xlsx 格式文件（目前不支持对象、窗格嵌入），小于 10MB',
  '11': '请上传 Pixso 平台导出 Handoff 评审文件，小于 100MB',
  [HTML_REVIEW_TYPE]: '请上传 html 评审文件 zip 包，小于 500MB',
};

/** 项目对象（来自 /uedro/web/project/v1/projectList）：{projNum,projName,projManager,...}。 */
interface Project {
  projNum: string;
  projName: string;
  projManager?: string;
  [k: string]: any;
}

async function searchReviewProjects(query: string, signal?: AbortSignal): Promise<Project[]> {
  const response = await fetch('/api/hik/uedro/projectList', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ projNumOrName: query, processType: 1, pageNo: 1, pageSize: 10 }),
    signal,
  });
  const result = await response.json().catch(() => null);
  return Array.isArray(result?.data?.list) ? result.data.list : [];
}

/** 评审稿上传响应 data：{manuscriptId,url,compressUrl,staticTempFileDir,menInfo,reviewType}。 */
interface UploadInfo {
  manuscriptId: string;
  url: string;
  reviewType?: string;
  fileName?: string;
  [k: string]: any;
}

/** 把原站 `YYYY/MM/DD HH:mm:ss` 转成 datetime-local 的 `YYYY-MM-DDTHH:mm`。 */
function toDatetimeLocal(s: string): string {
  if (!s) return '';
  const m = s.match(/^(\d{4})\/(\d{2})\/(\d{2})\s+(\d{2}):(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
  const d = new Date(s);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 评审模式：新建 / 更新评审稿（reUpload） / 更新评审信息（reviewEdit）。 */
type ReviewMode = 'create' | 'update-manuscript' | 'update-info';

/** reUploadManuscript 响应 data：{manuscriptId, middleManuscriptId, reviewType, ...}。 */
interface ReUploadInfo {
  manuscriptId: string;
  middleManuscriptId: string;
  reviewType?: string;
  fileName?: string;
  [k: string]: any;
}

interface ReviewManuscriptVersion {
  manuscriptId: string;
  version?: number;
  carrierType?: string;
  h5Size?: string;
}

async function loadLatestReviewManuscript(reviewId: string): Promise<ReviewManuscriptVersion | undefined> {
  const response = await fetch('/api/hik/uedro/subProcess', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ reviewId, pageNo: 1, pageSize: 10000 }),
    cache: 'no-store',
  });
  const payload = await response.json();
  if (!response.ok || !payload?.ok || !Array.isArray(payload.data?.list)) return;
  let latest: ReviewManuscriptVersion | undefined;
  for (const item of payload.data.list) {
    if (typeof item?.manuscriptId !== 'string' || !item.manuscriptId) continue;
    const value = Number(item.version);
    const version = Number.isFinite(value) ? value : undefined;
    if (!latest || (version ?? 0) >= (latest.version ?? 0)) {
      latest = { manuscriptId: item.manuscriptId, version, carrierType: item.carrierType, h5Size: item.h5Size };
    }
  }
  return latest;
}

interface ReviewFormProps {
  open: boolean;
  onClose: () => void;
  projectId?: string;
  entryFile?: string | null;
  workspaceContext?: WorkspaceCollabContext | null;
  overviewWorkspaceId?: string;
  portalHost?: HTMLElement | null;
}

export function ReviewAddModal({
  open,
  onClose,
  projectId,
  entryFile,
  workspaceContext,
  overviewWorkspaceId,
  portalHost,
}: ReviewFormProps) {
  const [mode, setMode] = useState<ReviewMode>('create');
  // 是否存在可更新的评审单（oneByReviewId 的 data !== null）。
  const [hasExistingReview, setHasExistingReview] = useState(false);
  // 绑定的评审单已关闭/已完成（endStatus=3）：不能更新，只能新建。
  const [reviewClosed, setReviewClosed] = useState(false);
  // 是否取到了完整的可编辑信息（reviewRepeat 的 data）。取不到时只能"更新评审稿"，
  // 否则 reviewEdit 会用空数组覆盖远端评委。
  const [hasReviewInfo, setHasReviewInfo] = useState(false);
  // 更新模式所选评审单的 ID。
  const [boundReviewId, setBoundReviewId] = useState<string | null>(null);
  // 当前评审稿 ID（更新评审稿时 reUpload 的必填字段）。
  const [currentManuscript, setCurrentManuscript] = useState<ReviewManuscriptVersion>();
  const currentManuscriptId = currentManuscript?.manuscriptId ?? '';
  // 已有评审的评审类型（更新模式不改类型，上传提示按它选）。
  const [existingReviewType, setExistingReviewType] = useState('1');
  // 已有评审的类型归属（oneByReviewId.data.reviewModel：1 项目 / 2 部门）。
  const [existingReviewModel, setExistingReviewModel] = useState<1 | 2>(2);
  // 已有评审绑定的羽点项目号 / 项目名（仅项目评审有值）。
  const [existingProjectId, setExistingProjectId] = useState('');
  const [existingProjectName, setExistingProjectName] = useState('');
  // 更新评审稿：reUploadManuscript 的中间结果。
  const [reUploadInfo, setReUploadInfo] = useState<ReUploadInfo | null>(null);
  // 更新模式提交 reviewEdit 用的原始 preReviewEndTime（原站格式）。
  const rawEndtimeRef = useRef('');
  // 是否正在探测项目绑定的评审单（探测期间禁用模式切换）。
  const [probing, setProbing] = useState(false);
  const [reviewLookupError, setReviewLookupError] = useState<string | null>(null);
  const taskWorkspaceId = projectId && !overviewWorkspaceId && workspaceContext?.workspaceType === 'team'
    ? workspaceContext.workspaceId : undefined;
  const hasIrdmsContext = workspaceContext?.workspaceKind === 'irdms'
    && workspaceContext.workspaceId === (overviewWorkspaceId ?? taskWorkspaceId);
  const contextProjectNumber = hasIrdmsContext ? workspaceContext.irdmsProjectId?.trim() : undefined;
  const [taskIrdmsBinding, setTaskIrdmsBinding] = useState<{ workspaceId: string; projectNumber: string } | null>(null);
  const taskProjectNumber = taskIrdmsBinding?.workspaceId === taskWorkspaceId ? taskIrdmsBinding?.projectNumber : undefined;
  const irdmsProjectNumber = contextProjectNumber || taskProjectNumber;
  const isIrdmsReview = hasIrdmsContext || Boolean(irdmsProjectNumber);
  const [chosenReviewModel, setChosenReviewModel] = useState<1 | 2>();
  const reviewModel = chosenReviewModel ?? (isIrdmsReview ? 1 : 2);
  const usesReviewTemplate = reviewModel === 1;
  const [linkedProject, setLinkedProject] = useState<Project | null>(null);
  // null 表示用户清空了项目，undefined 表示可使用关联项目。
  const [chosenProject, setChosenProject] = useState<Project | null>();
  const defaultProject = linkedProject?.projNum === irdmsProjectNumber ? linkedProject : null;
  const project = chosenProject === undefined ? defaultProject : chosenProject;
  const [reviewTemplates, setReviewTemplates] = useState<any[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<any>(null);
  const [reviewNameText, setReviewNameText] = useState('');
  const [subtype, setSubtype] = useState('1');
  const [carrierType, setCarrierType] = useState<HtmlReviewCarrierType>('web');
  const [h5Size, setH5Size] = useState(DEFAULT_HTML_REVIEW_H5_SIZE);
  const [endtime, setEndtime] = useState(''); // datetime-local 值
  const [content, setContent] = useState(''); // 评审备注
  // 人员（对象数组，原站把整个人员对象塞进提交体）
  const [mainjudge, setMainjudge] = useState<Person[]>([]);
  const [author, setAuthor] = useState<Person[]>([]);
  const [coreReviewers, setCoreReviewers] = useState<Person[]>([]);
  const [judgelist, setJudgelist] = useState<Person[]>([]); // 团队评委（非必填）
  const [addPersonList, setAddPersonList] = useState<Person[]>([]); // 抄送（非必填）
  // 评审稿
  const [uploadInfo, setUploadInfo] = useState<UploadInfo | null>(null);
  const [uploading, setUploading] = useState(false);
  // 评审稿来源：'project' 根据子类型生成任务 ZIP / 'upload' 手动上传
  const [manuscriptSource, setManuscriptSource] = useState<'project' | 'upload'>('project');
  const effectiveSubtype = mode === 'create' ? subtype : existingReviewType;
  const overviewReviewType = overviewWorkspaceId && isWorkspaceOverviewReviewType(effectiveSubtype) ? effectiveSubtype : undefined;
  const needsOverviewFile = Boolean(mode !== 'update-info' && overviewReviewType && overviewReviewUsesSingleFile(overviewReviewType));
  const [overviewFiles, setOverviewFiles] = useState<WorkspaceOverviewResponse | null>(null);
  const [selectedOverviewFile, setSelectedOverviewFile] = useState('');
  const [loadingOverviewFiles, setLoadingOverviewFiles] = useState(false);
  const overviewFileOptions = useMemo(() => {
    if (!needsOverviewFile || !overviewReviewType || !overviewFiles) return [];
    return overviewReviewFileOptions(overviewFiles, overviewReviewType);
  }, [needsOverviewFile, overviewReviewType, overviewFiles]);
  const overviewReferenceId = overviewFileOptions.length === 1 ? overviewFileOptions[0]?.id : selectedOverviewFile;
  // 当前 open-design 项目名称（用于"来自当前项目"时显示 zip 文件名）
  const [odProjectName, setOdProjectName] = useState('');
  // 从当前项目打包 ZIP 并上传中
  const [exporting, setExporting] = useState(false);
  // 提交
  const [submitting, setSubmitting] = useState(false);
  const t = useT();
  const [error, setError] = useState<string | null>(null);
  // 字段级错误：提交时收集，填写正确后自动清除对应 key。
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  /** 清除某个字段的错误（值变更后调用）。 */
  function clearFieldError(key: string) {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  /**
   * 作者或组长变更后同步组长字段的重复提示：重复仍存在则提示，
   * 已解除则清除（不影响组长的必填错误）。
   */
  function syncAuthorLeaderErrors(nextAuthor: Person[], nextMain: Person[]) {
    setFieldErrors((prev) => {
      const next = { ...prev };
      if (next.mainjudge === AUTHOR_LEADER_DUP_MSG) delete next.mainjudge;
      if (findAuthorLeaderDup(nextAuthor, nextMain)) {
        next.mainjudge = AUTHOR_LEADER_DUP_MSG;
      }
      return next;
    });
  }

  const aliveRef = useRef(true);
  const overviewSubmitting = useRef(false);
  const taskUpdating = useRef(false);
  const pendingTaskReview = useRef<{ projectId: string; reviewId: string; manuscriptId: string; subtype: string } | null>(null);

  useEffect(() => {
    if (!open || !taskWorkspaceId || contextProjectNumber || workspaceContext?.workspaceKind === 'normal') return;
    const request = new AbortController();
    void fetch(`/api/hdw/api/team/${encodeURIComponent(taskWorkspaceId)}`, { cache: 'no-store', signal: request.signal })
      .then(async response => {
        const body = response.ok ? await response.json() : null;
        const value = body?.data?.irdms_project_id;
        if (!request.signal.aborted && body?.code === 0 && typeof value === 'string' && value.trim()) {
          setTaskIrdmsBinding({ workspaceId: taskWorkspaceId, projectNumber: value.trim() });
        }
      })
      .catch(() => {});
    return () => request.abort();
  }, [open, taskWorkspaceId, contextProjectNumber, workspaceContext?.workspaceKind]);

  useEffect(() => {
    if (!open || !overviewWorkspaceId || !needsOverviewFile) return;
    const request = new AbortController();
    setOverviewFiles(null);
    setLoadingOverviewFiles(true);
    void loadOverview(overviewWorkspaceId, request.signal)
      .then(data => { if (!request.signal.aborted) setOverviewFiles(data); })
      .catch(() => {})
      .finally(() => { if (!request.signal.aborted) setLoadingOverviewFiles(false); });
    return () => request.abort();
  }, [open, overviewWorkspaceId, needsOverviewFile]);

  useEffect(() => {
    if (!open || !irdmsProjectNumber) return;
    const request = new AbortController();
    void searchReviewProjects(irdmsProjectNumber, request.signal)
      .then((projects) => {
        if (request.signal.aborted) return;
        setLinkedProject(projects.find((item) => item?.projNum === irdmsProjectNumber && item.projName) ?? null);
      })
      .catch(() => {
        // 查询失败时可手动选择羽点项目。
      });
    return () => request.abort();
  }, [open, irdmsProjectNumber]);

  // 默认结束时间：今 + 2 天 23:59:59（对齐原站 getEndDate(2)）。
  // 用 datetime-local 的 `YYYY-MM-DDTHH:mm` 格式。
  useEffect(() => {
    if (!open) return;
    const d = new Date(Date.now() + 2 * 86400000);
    d.setHours(23, 59, 59, 0);
    const pad = (n: number) => String(n).padStart(2, '0');
    setEndtime(
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`,
    );
 }, [open]);

  // 拉取当前 open-design 项目名称（用于"来自当前项目"显示 zip 文件名）。
  useEffect(() => {
    if (!open || !projectId) return;
    let cancelled = false;
    getProject(projectId)
      .then((proj) => {
        if (!cancelled && proj?.name) setOdProjectName(proj.name);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
 }, [open, projectId]);

  // 读取当前任务或成果总览绑定的评审单：
  //   1. 按入口查询绑定的 uedroReviewId。
  //   2. GET /api/hik/uedro/reviewOne?reviewId=…（上游 oneByReviewId）判断评审
  //      是否存在：data === null 表示不存在。评审稿 id 在这里
  //      必然查不到，所以不能用它当评审 id。
  //   3. 存在时再取 GET /api/hik/uedro/reviewRepeat 回填可编辑字段（人员/备注）。
  //      repeat 只对带评审流程的评审单可用，失败不影响存在性判断，但此时
  //      不能"更新评审信息"（否则会用空数组覆盖远端评委）。
  //   4. 更新评审稿优先使用 subProcess 的最新稿件，旧评审查询不到版本时兼容 repeat。
  useEffect(() => {
    const bindingPath = overviewWorkspaceId
      ? workspaceOverviewReviewApiPath(overviewWorkspaceId)
      : projectId && `/api/projects/${encodeURIComponent(projectId)}/uedro-review`;
    if (!open || !bindingPath) return;
    let cancelled = false;
    const alive = () => !cancelled && aliveRef.current;
    setProbing(true);
    setReviewLookupError(null);
    (async () => {
      try {
        const bindingResp = await fetch(bindingPath, {
          cache: 'no-store',
          ...(!overviewWorkspaceId && workspaceContext ? { headers: workspaceProjectHeaders(workspaceContext) } : {}),
        });
        const binding = await bindingResp.json().catch(() => null) as WorkspaceOverviewReviewBinding | null;
        if (!alive()) return;
        if (!overviewWorkspaceId && bindingResp.status === 409) {
          setReviewLookupError('请将当前任务同步到云端后再发起评审');
          return;
        }
        if (!bindingResp.ok || !binding || (binding.uedroReviewId !== null && typeof binding.uedroReviewId !== 'string')) {
          throw new Error('Review binding unavailable');
        }
        const reviewId = binding.uedroReviewId;
        setBoundReviewId(reviewId || null);
        if (!reviewId) return;

        const oneResp = await fetch(
          `/api/hik/uedro/reviewOne?reviewId=${encodeURIComponent(reviewId)}`,
          { cache: 'no-store' },
        );
        const oneJson = await oneResp.json().catch(() => null);
        if (!alive()) return;
        if (!oneResp.ok || (oneJson?.data !== null && (!oneJson?.ok || !oneJson.data))) {
          throw new Error('Review unavailable');
        }
        if (oneJson.data === null) {
          setHasExistingReview(false);
          setHasReviewInfo(false);
          return;
        }
        const one = oneJson.data;
        // 已关闭/已完成的评审单（上游 endStatus=3）不能再更新，等同"无评审单"。
        const endStatusNum = Number(one.endStatus);
        if (Number.isFinite(endStatusNum) && endStatusNum === 3) {
          setReviewClosed(true);
          setHasExistingReview(false);
          setHasReviewInfo(false);
          return;
        }
        setReviewClosed(false);
        setHasExistingReview(true);
        // 主数据能回填的基础字段：名称 / 类型 / 截止时间 / 备注。
        if (typeof one.reviewName === 'string') setReviewNameText(one.reviewName);
        let detectedType = one.reviewType == null ? '' : String(one.reviewType);
        // 评审类型归属（项目评审/部门评审）与项目名称，用于更新模式的只读展示。
        const rmNum = Number(one.reviewModel);
        const model: 1 | 2 = rmNum === 1 || rmNum === 2 ? rmNum : one.projectId ? 1 : 2;
        setExistingReviewModel(model);
        const projNum = typeof one.projectId === 'string' ? one.projectId.trim() : '';
        setExistingProjectId(projNum);
        setExistingProjectName('');
        if (model === 1 && projNum) {
          // 项目评审：用项目号反查项目名（失败不打断回填，只显示项目号）。
          fetch('/api/hik/uedro/projectList', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projNumOrName: projNum, processType: 1, pageNo: 1, pageSize: 10 }),
          })
            .then((r) => r.json().catch(() => null))
            .then((pj) => {
              if (!alive()) return;
              const list = Array.isArray(pj?.data?.list) ? pj.data.list : [];
              const hit = list.find((p: Project) => p.projNum === projNum) ?? list[0];
              if (hit?.projName) setExistingProjectName(hit.projName);
            })
            .catch(() => {});
        }
        if (typeof one.preReviewEndTime === 'string' && one.preReviewEndTime) {
          rawEndtimeRef.current = one.preReviewEndTime;
        }
        const endLocal = toDatetimeLocal(one.preReviewEndTimeDate ?? one.preReviewEndTime ?? '');
        if (endLocal) setEndtime(endLocal);
        if (typeof one.content === 'string') setContent(one.content);

        // 人员/备注/稿件 id 只有 repeat 给得全。
        let infoLoaded = false;
        let manuscriptId = '';
        try {
          const repResp = await fetch(
            `/api/hik/uedro/reviewRepeat?reviewId=${encodeURIComponent(reviewId)}`,
          );
          const repJson = await repResp.json().catch(() => null);
          if (alive() && repResp.ok && repJson?.ok && repJson.data != null) {
            const d = repJson.data;
            infoLoaded = true;
            rawEndtimeRef.current = d.preReviewEndTime ?? rawEndtimeRef.current;
            if (typeof d.reviewName === 'string' && d.reviewName) setReviewNameText(d.reviewName);
            if (!detectedType && d.reviewType != null) detectedType = String(d.reviewType);
            const repEndLocal = toDatetimeLocal(d.preReviewEndTime ?? '');
            if (repEndLocal) setEndtime(repEndLocal);
            // reviewers 的第一个是组长，其余为团队评委；团队评委剔除作者。
            const reviewers = Array.isArray(d.reviewers) ? d.reviewers : [];
            const leader = reviewers[0] ?? null;
            const teamJudges = reviewers.slice(1);
            setMainjudge(leader ? [leader] : (Array.isArray(d.designers) ? d.designers : []));
            setCoreReviewers(Array.isArray(d.coreReviewers) ? d.coreReviewers : []);
            const authorList = Array.isArray(d.author) ? d.author : [];
            setAuthor(authorList);
            const authorIds = new Set(authorList.map((p: Person) => p.id).filter(Boolean));
            const authorNames = new Set(authorList.map((p: Person) => p.name).filter(Boolean));
            setJudgelist(
              teamJudges.filter(
                (p: Person) => !(authorIds.has(p.id) || authorNames.has(p.name)),
              ),
            );
            if (typeof d.content === 'string') setContent(d.content);
            setAddPersonList(Array.isArray(d.copyPersons) ? d.copyPersons : []);
            if (typeof d.manuscriptId === 'string' && d.manuscriptId) {
              manuscriptId = d.manuscriptId;
            }
          }
        } catch {
          // repeat 仅用于回填；失败时保留 oneByReviewId 给到的基础字段。
        }

        const latest = await loadLatestReviewManuscript(reviewId).catch(() => undefined);
        if (!alive()) return;
        if (!latest && !manuscriptId && !infoLoaded) throw new Error('Review manuscript unavailable');
        const reviewType = detectedType || '1';
        setExistingReviewType(reviewType);
        setCurrentManuscript(latest ?? (manuscriptId ? { manuscriptId } : undefined));
        const existingCarrier = latest?.carrierType ?? one.carrierType;
        const existingSize = latest?.h5Size ?? one.h5Size;
        if (existingCarrier === 'web' || existingCarrier === 'h5') setCarrierType(existingCarrier);
        if (HTML_REVIEW_H5_SIZES.some(option => option.value === existingSize)) setH5Size(existingSize);
        setHasReviewInfo(infoLoaded);
        const canBuildByDefault = overviewWorkspaceId ? isWorkspaceOverviewReviewType(reviewType)
          : reviewType === '1' || reviewType === HTML_REVIEW_TYPE;
        const canReplace = (latest || manuscriptId) && (!overviewWorkspaceId || canBuildByDefault);
        setMode(canReplace && (canBuildByDefault || !infoLoaded)
          ? 'update-manuscript' : infoLoaded ? 'update-info' : 'create');
      } catch {
        if (alive()) setReviewLookupError('读取原评审失败，请关闭后重试');
      } finally {
        if (alive()) setProbing(false);
      }
    })();
    return () => {
      cancelled = true;
    };
 }, [open, projectId, workspaceContext, overviewWorkspaceId]);

  // 打开时预填"作者"为当前登录用户。
  useEffect(() => {
    if (!open) return;
    // 只从 session 拿 displayName，再调 uedro userList 查完整 Person。
    const info = getStoredUserInfo();
    const displayName = info?.displayName;
    if (!displayName) return;
    let cancelled = false;
    fetch('/api/hik/uedro/userList', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userName: displayName, pageNo: 1, pageSize: 15 }),
    })
      .then((r) => r.json().catch(() => null))
      .then((j) => {
        if (cancelled) return;
        const list: Person[] = Array.isArray(j?.data?.list) ? j.data.list : [];
        const person = list[0];
        if (person) setAuthor([person]);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open]);

  // 组件卸载 / 关闭后不再写状态。
  useEffect(() => {
    aliveRef.current = open;
    if (!open) {
      // 关闭时清空所有表单状态，下次打开是干净初始态。
      setMode('create');
      setHasExistingReview(false);
      setHasReviewInfo(false);
      setReviewClosed(false);
      setBoundReviewId(null);
      setCurrentManuscript(undefined);
      setExistingReviewType('1');
      setExistingReviewModel(2);
      setExistingProjectId('');
      setExistingProjectName('');
      setReUploadInfo(null);
      rawEndtimeRef.current = '';
      setProbing(false);
      setReviewLookupError(null);
      pendingTaskReview.current = null;
      setChosenReviewModel(undefined);
      setTaskIrdmsBinding(null);
      setChosenProject(undefined);
      setLinkedProject(null);
      setReviewTemplates([]);
      setSelectedTemplate(null);
      setReviewNameText('');
      setSubtype('1');
      setSelectedOverviewFile('');
      setCarrierType('web');
      setH5Size(DEFAULT_HTML_REVIEW_H5_SIZE);
      setEndtime('');
      setContent('');
      setMainjudge([]);
      setAuthor([]);
      setCoreReviewers([]);
      setJudgelist([]);
      setAddPersonList([]);
      setUploadInfo(null);
      setUploading(false);
      setManuscriptSource('project');
      setOdProjectName('');
      setExporting(false);
      setSubmitting(false);
      setError(null);

      setFieldErrors({});
    }
  }, [open, overviewWorkspaceId]);

  // Esc 关闭。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (!submitting && !overviewSubmitting.current && !taskUpdating.current) onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, submitting]);

  const reviewNameForSubmit = useMemo(() => {
    if (usesReviewTemplate) {
      // 原站提交的是 JSON.stringify(模板对象) —— 对齐原站 select3 的 value。
      return selectedTemplate ? JSON.stringify(selectedTemplate) : '';
    }
    return reviewNameText;
  }, [usesReviewTemplate, selectedTemplate, reviewNameText]);

  /** 是否处于任一"更新"模式（更新模式下基础字段全部禁用）。 */
  const isUpdate = mode !== 'create';
  const isInfoUpdate = mode === 'update-info';
  const isManuscriptUpdate = mode === 'update-manuscript';
  /** 更新模式沿用已有评审的类型归属；新建模式用当前选择。 */
  const effectiveReviewModel = isUpdate ? existingReviewModel : reviewModel;
  /** 更新模式下项目名称的展示串（对齐 ProjectPicker：`（projNum）projName`）。 */
  const existingProjectLabel = existingProjectId
    ? existingProjectName
      ? `（${existingProjectId}）${existingProjectName}`
      : existingProjectId
    : '';

  /** endtime 转原站格式 `YYYY/MM/DD HH:mm:ss`。 */
  const endtimeForSubmit = useMemo(() => {
    if (!endtime) return '';
    // datetime-local 是 "YYYY-MM-DDTHH:mm"，补秒并换分隔符。
    const d = new Date(endtime);
    if (Number.isNaN(d.getTime())) return '';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:59`;
  }, [endtime]);

  const templateProjectNumber = open && !isUpdate && usesReviewTemplate ? project?.projNum : undefined;
  useEffect(() => {
    setReviewTemplates([]);
    setSelectedTemplate(null);
    if (!templateProjectNumber) return;
    const request = new AbortController();
    async function loadReviewTemplates() {
      try {
        const resp = await fetch('/api/hik/uedro/reviewName', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId: templateProjectNumber }),
          signal: request.signal,
        });
        const j = await resp.json().catch(() => null);
        if (request.signal.aborted) return;
        if (!resp.ok || !j?.ok) {
          notifyToast({ message: userFacingError(j?.error, t, 'feedback.reviewInfoFailed'), tone: 'error' });
          return;
        }
        const templates: unknown = typeof j.data === 'string' ? JSON.parse(j.data) : j.data;
        const valid = Array.isArray(templates) ? templates.filter(x => x && typeof x === 'object') : [];
        setReviewTemplates(valid);
        if (!isIrdmsReview) setSelectedTemplate(valid[0] ?? null);
        if (!valid.length) setError('该项目没有可用的评审名称模板');
      } catch (err: unknown) {
        if (request.signal.aborted) return;
        notifyToast({ message: userFacingError(err, t, 'feedback.loadReviewFailed'), tone: 'error' });
      }
    }
    void loadReviewTemplates();
    return () => request.abort();
  }, [templateProjectNumber, isIrdmsReview, t]);

  /** 上传评审稿：multipart/form-data，字段 file + excelJson（固定空串）。 */
  /** 当前任务生成的 ZIP 文件名。 */
  const projectZipName = useMemo(() => {
    const raw = odProjectName.trim() || (effectiveSubtype === HTML_REVIEW_TYPE ? 'html-review'
      : effectiveSubtype === '1' ? '交互评审稿' : 'axure-prototype');
    const name = raw
      .replace(/[/\\:*?"<>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim() || 'axure-prototype';
    return `${name}.zip`;
  }, [odProjectName, effectiveSubtype]);

  async function handleUpload(file: File) {
    if (subtype === HTML_REVIEW_TYPE && (!/\.zip$/i.test(file.name) || file.size >= 500 * 1024 * 1024)) {
      setFieldErrors({ upload: 'html评审请上传小于 500MB 的 ZIP 压缩包' });
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('excelJson', '');
        appendHtmlReviewUploadFields(fd, subtype, carrierType, h5Size);
      const resp = await fetch('/api/hik/uedro/uploadManuscript', { method: 'POST', body: fd });
      const j = await resp.json().catch(() => null);
      if (!aliveRef.current) return;
      if (!resp.ok || !j?.ok) {
        notifyToast({ message: userFacingError(j?.error ?? j?.msg, t, 'feedback.uploadReviewFailed'), tone: 'error' });
        setUploadInfo(null);
        return;
      }
    setUploadInfo({ ...j.data, fileName: file.name });
      clearFieldError('upload');
   } catch (err: any) {
      if (!aliveRef.current) return;
      notifyToast({ message: userFacingError(err, t, 'feedback.uploadReviewFailed'), tone: 'error' });
    } finally {
      if (aliveRef.current) setUploading(false);
    }
  }

  /** 更新评审稿：重新上传（第一步，multipart：file + manuscriptId）。 */
  async function handleReUpload(file: File) {
    if (effectiveSubtype === HTML_REVIEW_TYPE && (!/\.zip$/i.test(file.name) || file.size >= 500 * 1024 * 1024)) {
      setFieldErrors({ upload: 'html评审请上传小于 500MB 的 ZIP 压缩包' });
      return;
    }
    setUploading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      // 这里要的是**稿件 id**：绑定值是评审 id，绝不能拿来兜底。
      fd.append('manuscriptId', currentManuscriptId);
      fd.append('excelJson', '');
      appendHtmlReviewUploadFields(fd, effectiveSubtype, carrierType, h5Size);
      const resp = await fetch('/api/hik/uedro/reUploadManuscript', { method: 'POST', body: fd });
      const j = await resp.json().catch(() => null);
      if (!aliveRef.current) return;
      if (!resp.ok || !j?.ok) {
        notifyToast({ message: userFacingError(j?.error ?? j?.msg, t, 'feedback.uploadReviewFailed'), tone: 'error' });
        setReUploadInfo(null);
        return;
      }
      setReUploadInfo({ ...j.data, fileName: file.name });
      // 与新建一致：羽点识别的稿件类型必须和该评审的类型一致。
      const uploadedType = j.data?.reviewType;
      if (uploadedType && String(uploadedType) !== effectiveSubtype) {
        setReUploadInfo(null);
        setFieldErrors({ upload: '评审类型与上传评审稿格式不一致' });
        return;
      }
      clearFieldError('upload');
    } catch (err: any) {
      if (!aliveRef.current) return;
      notifyToast({ message: userFacingError(err, t, 'feedback.uploadReviewFailed'), tone: 'error' });
    } finally {
      if (aliveRef.current) setUploading(false);
    }
  }

  /**
   * 评审绑定接口的请求头。
   *
   * PUT /api/projects/:id/uedro-review 走工作区写权限校验，daemon 要求请求
   * 显式带上 `x-od-workspace-*` 身份，否则直接 400 WORKSPACE_CONTEXT_REQUIRED
   * ——评审单建好了却绑不上，就是缺这组头。
   *
   * 身份优先取项目自己的 workspace-scope：同一个用户在个人空间与团队空间的
   * member id 不同，直接套用手上的 UI 上下文可能给错 workspace 的 member id。
   */
  async function resolveReviewBindingHeaders(): Promise<Record<string, string>> {
    const fromContext = workspaceContext
      ? (workspaceProjectHeaders(workspaceContext) as Record<string, string>)
      : {};
    if (!projectId) return fromContext;
    try {
      const resp = await fetch(
        `/api/projects/${encodeURIComponent(projectId)}/workspace-scope`,
        { headers: fromContext },
      );
      const json = await resp.json().catch(() => null);
      const scoped = projectWorkspaceContext(json?.scope);
      return scoped
        ? (workspaceProjectHeaders(scoped) as Record<string, string>)
        : fromContext;
    } catch {
      // scope 查不到时退回 UI 上下文；再不行就让 daemon 明确报错。
      return fromContext;
    }
  }

  async function finishTaskReview(review: NonNullable<typeof pendingTaskReview.current>) {
    try {
      const headers = await resolveReviewBindingHeaders();
      const resp = await fetch(
        `/api/projects/${encodeURIComponent(review.projectId)}/uedro-review`,
        {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ uedroReviewId: review.reviewId }),
        },
      );
      const json = await resp.json().catch(() => null);
      if (!aliveRef.current) return;
      if (!resp.ok || json?.remoteSaved !== true) throw new Error('Cloud review binding failed');
      pendingTaskReview.current = null;
      setUploadInfo(null);
    } catch {
      if (aliveRef.current) setError('羽点评审已创建，云端关联保存失败，请重试');
      return;
    }
    await finishCreatedReview(review.manuscriptId, review.subtype);
  }

  /** 创建成功后：提示、打开羽点评审页、关闭弹窗。 */
  async function finishCreatedReview(manuscriptId: string, reviewSubtype: string) {
    notifyToast({ message: t('feedback.created'), tone: 'success' });
    // 创建成功后用系统浏览器打开正式羽点评审页，随后关闭本 modal。
    const previewUrl = reviewSubtype === HTML_REVIEW_TYPE
      ? buildHtmlReviewUrl(manuscriptId)
      : buildManuscriptPreviewUrl(reviewSubtype, manuscriptId);
    if (previewUrl && aliveRef.current) {
      try {
        const launchUrl = await resolveUedroLaunchUrl(previewUrl);
        if (launchUrl && aliveRef.current) await openExternalUrl(launchUrl);
      } catch {
        // The review and its binding are already saved.
      }
    }
    if (aliveRef.current) onClose();
  }

  /** 提交评审。 */
  async function handleSubmit() {
    if (probing || reviewLookupError || submitting || overviewSubmitting.current || taskUpdating.current) return;
    setError(null);
    const pending = pendingTaskReview.current;
    if (mode === 'create' && pending && pending.projectId === projectId) {
      setSubmitting(true);
      try {
        await finishTaskReview(pending);
      } finally {
        if (aliveRef.current) setSubmitting(false);
      }
      return;
    }

    // ── 更新评审信息：走 reviewEdit，只改核心评委/团队评委/备注/抄送。──
    // 注意不要与"更新评审稿"的 reUploadManuscript/reUploadConfirm 混用。
    if (mode === 'update-info') {
      if (!boundReviewId) {
        setError('未找到可更新的评审单');
        return;
      }
      // 没有回填到现有评委时不能提交：reviewEdit 会按表单里的空数组覆盖远端。
      if (!canUpdateInfo) {
        setError('读取不到该评审的评委信息，请先切换"更新评审稿"或重新打开');
        return;
      }
      // reviewEdit 是整体覆盖：核心评委为空会把远端评委清空。
      if (!coreReviewers.length) {
        setFieldErrors({ coreReviewers: '请添加核心评委' });
        return;
      }
      setSubmitting(true);
      try {
        const resp = await fetch('/api/hik/uedro/reviewEdit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            reviewId: boundReviewId,
            preReviewEndTime: rawEndtimeRef.current,
            designers: mainjudge,
            reviewers: [...mainjudge, ...judgelist],
            coreReviewers,
            copyPersons: addPersonList,
            content,
          }),
        });
        const j = await resp.json().catch(() => null);
        if (!aliveRef.current) return;
        if (!resp.ok || !j?.ok) {
          notifyToast({ message: userFacingError(j?.error ?? j?.msg, t, 'feedback.saveFailed'), tone: 'error' });
          return;
        }
        notifyToast({ message: t('feedback.updated'), tone: 'success' });
        if (aliveRef.current) onClose();
      } catch (err: any) {
        if (!aliveRef.current) return;
        notifyToast({ message: userFacingError(err, t, 'feedback.saveFailed'), tone: 'error' });
      } finally {
        if (aliveRef.current) setSubmitting(false);
      }
      return;
    }

    // ── 更新评审稿：reUploadManuscript（上传阶段） → reUploadConfirm。──
    if (mode === 'update-manuscript') {
      if (!boundReviewId) {
        setError('未找到可更新的评审单');
        return;
      }
      if (!canUpdateManuscript) {
        setFieldErrors({ upload: '缺少稿件 ID，无法更新评审稿' });
        return;
      }
      if (overviewWorkspaceId && overviewReviewType) {
        if (needsOverviewFile && !overviewFileOptions.some(file => file.id === overviewReferenceId)) {
          setFieldErrors({ upload: t(overviewFileOptions.length ? 'workspaceOverview.selectSource' : 'workspaceOverview.reviewSourceEmpty') });
          return;
        }
        overviewSubmitting.current = true;
        setSubmitting(true);
        setFieldErrors({});
        const key = `overview-review-update:${JSON.stringify([getStoredUsername(), overviewWorkspaceId, boundReviewId])}`;
        try {
          const requestId = localStorage.getItem(key) ?? randomUUID();
          localStorage.setItem(key, requestId);
          const body: WorkspaceOverviewReviewUpdateRequest & UedroOverviewReviewSource = {
            overviewWorkspaceId, requestId, reviewId: boundReviewId, reviewType: overviewReviewType,
            ...(overviewReferenceId ? { referenceId: overviewReferenceId } : {}),
            ...(content ? { description: content } : {}),
          };
          const response = await fetch(UEDRO_REPLACE_MANUSCRIPT_API_PATH, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
          });
          const result = await response.json().catch(() => null);
          if (!response.ok || !result?.ok || result.data?.reviewId !== boundReviewId || !result.data?.manuscriptId) {
            if (response.status === 422 && localStorage.getItem(key) === requestId) localStorage.removeItem(key);
            if (aliveRef.current) setFieldErrors({ upload: typeof result?.msg === 'string'
              ? result.msg : userFacingError(result?.error, t, 'feedback.updateReviewFailed') });
            return;
          }
          if (localStorage.getItem(key) === requestId) localStorage.removeItem(key);
          if (aliveRef.current) {
            notifyToast({
              message: t(result.data.latestVersionVerified ? 'workspaceOverview.reviewUpdateSuccess' : 'workspaceOverview.reviewUpdatePending'),
              tone: 'success',
            });
            onClose();
          }
        } catch (failure) {
          if (aliveRef.current) setFieldErrors({ upload: userFacingError(failure, t, 'feedback.updateReviewFailed') });
        } finally {
          overviewSubmitting.current = false;
          if (aliveRef.current) setSubmitting(false);
        }
        return;
      }
      if (manuscriptSource === 'upload' && !reUploadInfo?.middleManuscriptId) {
        setFieldErrors({ upload: '请上传评审稿' });
        return;
      }
      taskUpdating.current = true;
      setSubmitting(true);
      try {
        let middleManuscriptId = reUploadInfo?.middleManuscriptId ?? '';
        let finalManuscriptId = reUploadInfo?.manuscriptId || currentManuscriptId;
        if (manuscriptSource === 'project') {
          if (!projectId) {
            setFieldErrors({ upload: '无法获取当前任务' });
            return;
          }
          setExporting(true);
          const result = effectiveSubtype === HTML_REVIEW_TYPE
            ? await exportProjectAsHtmlReviewZip({ projectId, projectName: odProjectName, entryFile, workspaceContext })
            : await exportProjectAsAxureZip({
              projectId, projectName: odProjectName, returnBlob: true,
              ...(effectiveSubtype === '1' ? { interactionReview: { entryFile, workspaceContext } } : {}),
            });
          if (!result.ok) {
            const msg = userFacingError(result.error, t, 'feedback.uploadReviewFailed');
            notifyToast({ message: msg, tone: 'error' });
            setFieldErrors({ upload: msg });
            return;
          }
          if (!result.blob || !result.zipName) {
            const msg = '生成评审稿 ZIP 失败：未生成文件';
            notifyToast({ message: msg, tone: 'error' });
            setFieldErrors({ upload: msg });
            return;
          }
          const file = new File([result.blob], `${result.zipName}.zip`, { type: 'application/zip' });
          const fd = new FormData();
          fd.append('file', file);
          fd.append('manuscriptId', currentManuscriptId);
          fd.append('excelJson', '');
          appendHtmlReviewUploadFields(fd, effectiveSubtype, carrierType, h5Size);
          const upResp = await fetch('/api/hik/uedro/reUploadManuscript', { method: 'POST', body: fd });
          const upJson = await upResp.json().catch(() => null);
          if (!aliveRef.current) return;
          if (!upResp.ok || !upJson?.ok) {
            const msg = userFacingError(upJson?.error ?? upJson?.msg, t, 'feedback.uploadReviewFailed');
            notifyToast({ message: msg, tone: 'error' });
            setFieldErrors({ upload: msg });
            return;
          }
          middleManuscriptId = upJson.data?.middleManuscriptId;
          finalManuscriptId = upJson.data?.manuscriptId || currentManuscriptId;
          if (upJson.data?.reviewType && String(upJson.data.reviewType) !== effectiveSubtype) {
            setFieldErrors({ upload: '评审类型与上传评审稿格式不一致' });
            return;
          }
        }
        if (!middleManuscriptId) {
          setFieldErrors({ upload: t('feedback.reviewUploadResultFailed') });
          return;
        }
        const resp = await fetch(UEDRO_REPLACE_MANUSCRIPT_API_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            manuscriptId: finalManuscriptId,
            middleManuscriptId,
            description: content,
          }),
        });
        const j = await resp.json().catch(() => null);
        if (!aliveRef.current) return;
        if (!resp.ok || !j?.ok) {
          notifyToast({ message: userFacingError(j?.error ?? j?.msg, t, 'feedback.saveFailed'), tone: 'error' });
          return;
        }
        const latest = await loadLatestReviewManuscript(boundReviewId).catch(() => undefined);
        if (!aliveRef.current) return;
        const version = currentManuscript?.version;
        const updated = latest && ((latest.manuscriptId === middleManuscriptId && middleManuscriptId !== currentManuscriptId)
          || (latest.manuscriptId === finalManuscriptId && finalManuscriptId !== currentManuscriptId)
          || (version !== undefined && latest.version !== undefined && latest.version > version));
        notifyToast({ message: t(updated ? 'feedback.updated' : 'workspaceOverview.reviewUpdatePending'), tone: 'success' });
        if (updated) {
          const previewUrl = effectiveSubtype === HTML_REVIEW_TYPE
            ? buildHtmlReviewUrl(latest.manuscriptId)
            : buildManuscriptPreviewUrl(effectiveSubtype, latest.manuscriptId);
          if (previewUrl) {
            try {
              const launchUrl = await resolveUedroLaunchUrl(previewUrl);
              if (launchUrl && aliveRef.current) await openExternalUrl(launchUrl);
            } catch {
              // 羽点已经确认更新，打开预览失败不应被视为提交失败。
            }
          }
        }
        setReUploadInfo(null);
        if (aliveRef.current) onClose();
      } catch (err: any) {
        if (!aliveRef.current) return;
        notifyToast({ message: userFacingError(err, t, 'feedback.saveFailed'), tone: 'error' });
      } finally {
        taskUpdating.current = false;
        if (aliveRef.current) {
          setExporting(false);
          setSubmitting(false);
        }
      }
      return;
    }

    const errs: Record<string, string> = {};
    // 必填校验（对齐原站 rules）。
    if (reviewModel === 1 && !project?.projNum) {
      errs.project = '请选择项目';
    }
    if (!reviewNameForSubmit) {
      errs.reviewName = usesReviewTemplate ? '请选择评审名称' : '请输入评审名称';
    }
    if (!endtime) {
      errs.endtime = '请选择结束时间';
    }
    if (!mainjudge.length) {
      errs.mainjudge = '请添加评审组长';
    }
    if (!author.length) {
      errs.author = '请添加作者';
    }
    if (!coreReviewers.length) {
      errs.coreReviewers = '请添加核心评委';
    }
    // "来自当前项目"时评审稿在提交时自动生成，无需校验；仅"上传"模式校验。
    if (manuscriptSource === 'upload' && !uploadInfo?.manuscriptId) {
      errs.upload = '请上传评审稿';
    }
    if (needsOverviewFile && overviewFileOptions.length > 1 && !overviewReferenceId) {
      errs.upload = t('workspaceOverview.selectSource');
    }
    if (Object.keys(errs).length) {
      setFieldErrors(errs);
      return;
    }
    // 核心评委不得与评审组长同名。
    const mainNames = new Set(mainjudge.map((p) => p.name));
    const dup = coreReviewers.find((p) => mainNames.has(p.name));
    if (dup) {
      setFieldErrors({ coreReviewers: '评审组长与评委重复' });
      return;
    }
    // 作者不能与评审组长相同（提示显示在组长字段下）。
    const dupAuthor = findAuthorLeaderDup(author, mainjudge);
    if (dupAuthor) {
      setFieldErrors({ mainjudge: AUTHOR_LEADER_DUP_MSG });
      return;
    }
    // "上传"模式：校验已有 uploadInfo 的类型一致性。
    if (manuscriptSource === 'upload' && uploadInfo?.reviewType && String(uploadInfo.reviewType) !== subtype) {
      setFieldErrors({ upload: '评审类型与上传评审稿格式不一致' });
      return;
    }

    const reviewFields = {
      reviewName: reviewNameForSubmit,
      description: content,
      reviewType: subtype,
      preReviewEndTime: endtimeForSubmit,
      reviewerMain: mainjudge,
      author,
      reviewers: judgelist,
      coreReviewers,
      copyPersons: addPersonList,
      reviewModel,
      ...(reviewModel === 1 && project ? {
        projectId: project.projNum, projManager: project.projManager ?? '', projName: project.projName,
      } : {}),
    };

    if (overviewWorkspaceId && overviewReviewType) {
      overviewSubmitting.current = true;
      setSubmitting(true);
      setFieldErrors({});
      try {
        const scope = [getStoredUsername(), overviewWorkspaceId];
        if (overviewReviewType !== HTML_REVIEW_TYPE) scope.push(overviewReviewType, overviewReferenceId || '');
        const key = `overview-review:${JSON.stringify(scope)}`;
        const requestId = localStorage.getItem(key) ?? randomUUID();
        localStorage.setItem(key, requestId);
        const body: WorkspaceOverviewReviewRequest & UedroOverviewReviewSource = {
          ...reviewFields, overviewWorkspaceId, requestId, reviewType: overviewReviewType, carrierType, h5Size,
          ...(overviewReferenceId ? { referenceId: overviewReferenceId } : {}),
        };
        const response = await fetch(UEDRO_CREATE_REVIEW_API_PATH, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        const result = await response.json().catch(() => null);
        if (!response.ok || !result?.ok || !result.data?.manuscriptId) {
          if (aliveRef.current) setFieldErrors({ upload: typeof result?.msg === 'string'
            ? result.msg : userFacingError(result?.error, t, 'feedback.saveFailed') });
          return;
        }
        if (localStorage.getItem(key) === requestId) localStorage.removeItem(key);
        if (aliveRef.current) await finishCreatedReview(result.data.manuscriptId, overviewReviewType);
      } catch (error) {
        if (aliveRef.current) setFieldErrors({ upload: userFacingError(error, t, 'feedback.saveFailed') });
      } finally {
        overviewSubmitting.current = false;
        if (aliveRef.current) setSubmitting(false);
      }
      return;
    }

    // 解析最终 manuscriptId：
    // - "上传"模式：直接用已有 uploadInfo。
    // - "来自当前项目"模式：根据子类型导出任务 ZIP。
    setSubmitting(true);
    let manuscriptId = uploadInfo?.manuscriptId ?? '';
    if (manuscriptSource === 'project') {
      if (!projectId) {
        setFieldErrors({ upload: '无法获取当前任务' });
        setSubmitting(false);
        return;
      }
      setExporting(true);
      try {
        const result = subtype === HTML_REVIEW_TYPE
          ? await exportProjectAsHtmlReviewZip({ projectId, projectName: odProjectName, entryFile, workspaceContext })
          : await exportProjectAsAxureZip({
            projectId, projectName: odProjectName, returnBlob: true,
            ...(subtype === '1' ? { interactionReview: { entryFile, workspaceContext } } : {}),
          });
        if (!result.ok) {
          notifyToast({ message: userFacingError(result.error, t, 'feedback.uploadReviewFailed'), tone: 'error' });
          setFieldErrors({ upload: userFacingError(result.error, t, 'feedback.uploadReviewFailed') });
          setSubmitting(false);
          return;
        }
        if (!result.blob || !result.zipName) {
          const msg = '生成评审稿 ZIP 失败：未生成文件';
          notifyToast({ message: msg, tone: 'error' });
          setFieldErrors({ upload: msg });
          setSubmitting(false);
          return;
        }
        // blob → File → 上传拿 manuscriptId（临时文件流，浏览器自动回收）。
        const file = new File([result.blob], `${result.zipName}.zip`, { type: 'application/zip' });
        const fd = new FormData();
        fd.append('file', file);
        fd.append('excelJson', '');
        appendHtmlReviewUploadFields(fd, subtype, carrierType, h5Size);
        const upResp = await fetch('/api/hik/uedro/uploadManuscript', { method: 'POST', body: fd });
        const upJson = await upResp.json().catch(() => null);
        if (!aliveRef.current) return;
        if (!upResp.ok || !upJson?.ok) {
          const msg = userFacingError(upJson?.error ?? upJson?.msg, t, 'feedback.uploadReviewFailed');
          notifyToast({ message: msg, tone: 'error' });
          setFieldErrors({ upload: msg });
          setSubmitting(false);
          return;
        }
        if (upJson.data?.reviewType && String(upJson.data.reviewType) !== subtype) {
          setFieldErrors({ upload: '羽点识别的评审稿类型与当前选择不一致，请检查 ZIP 内容' });
          setSubmitting(false);
          return;
        }
        manuscriptId = upJson.data?.manuscriptId;
      } catch (err: any) {
        if (!aliveRef.current) return;
        const msg = userFacingError(err, t, 'feedback.uploadReviewFailed');
        notifyToast({ message: msg, tone: 'error' });
        setFieldErrors({ upload: msg });
        setSubmitting(false);
        return;
      } finally {
        if (aliveRef.current) setExporting(false);
      }
      if (!manuscriptId) {
        setFieldErrors({ upload: '上传后未获得评审稿 ID' });
        setSubmitting(false);
        return;
      }
    } else {
      // "上传"模式：到这里 uploadInfo 必非空。
      if (!uploadInfo?.manuscriptId) return;
      manuscriptId = uploadInfo.manuscriptId;
    }

    try {
      const resp = await fetch(UEDRO_CREATE_REVIEW_API_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...reviewFields, manuscriptId }),
      });
      const j = await resp.json().catch(() => null);
      if (!aliveRef.current) return;
      if (!resp.ok || !j?.ok) {
        notifyToast({ message: userFacingError(j?.error ?? j?.msg, t, 'feedback.saveFailed'), tone: 'error' });
        return;
      }
      // 绑定的是"评审 id"，不是稿件 id：reviewAddition 的 data 就是新评审 id。
      // 用稿件 id 绑定会让 oneByReviewId 查不到评审单（"未知错误"），因此拿不到
      // 评审 id 时宁可不写绑定，也不退回稿件 id。
      const createdReviewId =
        typeof j.data === 'string' && j.data
          ? j.data
          : typeof j.data?.reviewId === 'string' && j.data.reviewId
            ? j.data.reviewId
            : '';
      if (projectId && !createdReviewId) {
        notifyToast({
          message: '评审已创建，但没取到评审 id，未能与任务绑定',
          tone: 'error',
        });
        return;
      }
      if (projectId) {
        const review = { projectId, reviewId: createdReviewId, manuscriptId, subtype };
        pendingTaskReview.current = review;
        await finishTaskReview(review);
      } else {
        await finishCreatedReview(manuscriptId, subtype);
      }
    } catch (err: any) {
      if (!aliveRef.current) return;
      notifyToast({ message: userFacingError(err, t, 'feedback.saveFailed'), tone: 'error' });
    } finally {
      if (aliveRef.current) setSubmitting(false);
    }
  }

  /** 改变类型时保留稿件来源，导出阶段按选中类型生成对应的 ZIP。 */
  function switchSubtype(nextSubtype: string) {
    setSubtype(nextSubtype);
  }

  /** 切换评审类型时重置项目相关状态。 */
  function switchModel(m: 1 | 2) {
    setChosenReviewModel(m);
    setChosenProject(undefined);
    setReviewTemplates([]);
    setSelectedTemplate(null);
    setReviewNameText('');
    setError(null);
  }

  const canUpdateManuscript = hasExistingReview && Boolean(currentManuscriptId && (!overviewWorkspaceId || overviewReviewType));
  const canUpdateInfo = hasExistingReview && hasReviewInfo;
  const canSubmitMode = mode === 'create' || (mode === 'update-info' ? canUpdateInfo : canUpdateManuscript);
  const modesBusy = probing || submitting;
  const manuscriptModeDisabled = modesBusy || !canUpdateManuscript;
  const infoModeDisabled = modesBusy || !canUpdateInfo;

  function switchMode(next: ReviewMode) {
    if (modesBusy) return;
    if (next === 'update-manuscript' && manuscriptModeDisabled) return;
    if (next === 'update-info' && infoModeDisabled) return;
    setMode(next);
    setError(null);
    setFieldErrors({});
  }

  if (!open || typeof document === 'undefined') return null;

  const preparingReview = exporting || (submitting && mode !== 'update-info' && Boolean(overviewReviewType));
  const loadingLabel = preparingReview ? t('workspaceOverview.reviewPreparing')
    : submitting ? '提交中…' : '正在校验评审单…';
  const showReviewDownloadHint = preparingReview && (effectiveSubtype === '1' || effectiveSubtype === HTML_REVIEW_TYPE);

  return createPortal(
    <div data-dialog-backdrop=""
      className={styles.backdrop}
      role="presentation"
    >
     <div data-dialog-surface="standard" className={`${styles.shell} ${styles.createShell}`} role="dialog" aria-modal="true" aria-labelledby="review-add-title">
       <div data-dialog-part="header" className={styles.head}>
         <div className={styles.headMain}>
           <h2 id="review-add-title" data-dialog-part="title" className={styles.title}>
             发起评审
           </h2>
         </div>
         <button
           data-dialog-part="close"
           type="button"
           className={styles.closeBtn}
           onClick={onClose}
           disabled={submitting}
           aria-label="关闭"
         >
           ✕
         </button>
       </div>

       <div data-dialog-part="body" className={styles.body}>
         <div className={styles.formColumns}>
           <section className={styles.formColumn} aria-label="评审信息">
             <div data-dialog-field="" className={styles.item}>
               <label data-dialog-part="label" className={`${styles.itemLabel} ${styles.modeLabel}`}>
                 评审模式 <span className={styles.req}>*</span>
                 {reviewLookupError ? (
                   <span role="alert" className={styles.itemHint}>{reviewLookupError}</span>
                 ) : !probing && !reviewClosed && !hasExistingReview ? (
                   <span className={styles.itemHint}>{overviewWorkspaceId ? t('workspaceOverview.reviewEmpty') : '当前任务还没有评审单，只能新建评审'}</span>
                 ) : null}
               </label>
               <div className={styles.itemControl}>
                 <div className={styles.radioRow} role="radiogroup" aria-label="评审模式">
                   <label className={styles.radio}>
                     <input
                       type="radio"
                       name="review-mode"
                       checked={mode === 'create'}
                       onChange={() => switchMode('create')}
                     />
                     <span>新建评审</span>
                   </label>
                   <label className={styles.radio}>
                     <input
                       type="radio"
                       name="review-mode"
                       checked={mode === 'update-manuscript'}
                       onChange={() => switchMode('update-manuscript')}
                       disabled={manuscriptModeDisabled}
                     />
                     <span>更新评审稿</span>
                   </label>
                   <label className={styles.radio}>
                     <input
                       type="radio"
                       name="review-mode"
                       checked={mode === 'update-info'}
                       onChange={() => switchMode('update-info')}
                       disabled={infoModeDisabled}
                     />
                     <span>更新评审信息</span>
                   </label>
                 </div>
                 {reviewClosed ? (
                   <span className={styles.itemHint}>该评审单已关闭或已完成，只能新建评审</span>
                 ) : hasExistingReview && !hasReviewInfo ? (
                   <span className={styles.itemHint}>读取不到该评审的评委信息，暂时只能更新评审稿</span>
                 ) : isInfoUpdate ? (
                   <span className={styles.itemHint}>
                     更新评审信息仅可修改核心评委、团队评委、评审备注、抄送人员
                   </span>
                 ) : isManuscriptUpdate ? (
                   <span className={styles.itemHint}>
                     更新评审稿只替换评审稿件，评审信息与人员保持不变
                   </span>
                 ) : null}
               </div>
             </div>
             {isUpdate ? (
               <>
                 {/* 更新模式：评审类型（项目/部门）与项目名称只读，提交时原样保留。 */}
                 <div data-dialog-field="" className={styles.item}>
                   <label data-dialog-part="label" className={styles.itemLabel}>
                     评审类型 <span className={styles.req}>*</span>
                   </label>
                   <div className={styles.itemControl}>
                     <div className={styles.radioRow} role="radiogroup" aria-label="评审类型">
                       <label className={styles.radio}>
                         <input
                           type="radio"
                           name="review-model-readonly"
                           checked={effectiveReviewModel === 1}
                           disabled
                           readOnly
                         />
                         <span>项目评审</span>
                       </label>
                       <label className={styles.radio}>
                         <input
                           type="radio"
                           name="review-model-readonly"
                           checked={effectiveReviewModel === 2}
                           disabled
                           readOnly
                         />
                         <span>部门评审</span>
                       </label>
                     </div>
                   </div>
                 </div>
                 {effectiveReviewModel === 1 ? (
                   <div data-dialog-field="" className={styles.item}>
                     <label data-dialog-part="label" className={styles.itemLabel}>
                       项目名称 <span className={styles.req}>*</span>
                     </label>
                     <div className={styles.itemControl}>
                       <input
                         data-dialog-control=""
                         className={styles.input}
                         value={existingProjectLabel}
                         placeholder="（未获取到项目信息）"
                         disabled
                         readOnly
                       />
                     </div>
                   </div>
                 ) : null}
                 <div data-dialog-field="" className={styles.item}>
                   <label data-dialog-part="label" className={styles.itemLabel}>
                     评审名称 <span className={styles.req}>*</span>
                   </label>
                   <div className={styles.itemControl}>
                     <div className={styles.inlineRow}>
                       <input
                         data-dialog-control=""
                         className={styles.input}
                         value={reviewNameText}
                         disabled
                         readOnly
                       />
                       {/* 只读展示已有评审的子类型（交互/视觉/…），与新建布局一致。 */}
                       <CustomSelect
                         className={styles.subtypeInline}
                         triggerClassName={styles.subtypeTrigger}
                         value={effectiveSubtype}
                         options={[{ value: effectiveSubtype, label: subtypeLabelOf(effectiveSubtype) }]}
                         onChange={() => {}}
                         disabled
                         ariaLabel="评审子类型"
                       />
                     </div>
                   </div>
                 </div>
               </>
             ) : (
               <>
                 <div data-dialog-field="" className={styles.item}>
                   <label data-dialog-part="label" className={styles.itemLabel}>
                     评审类型 <span className={styles.req}>*</span>
                   </label>
                   <div className={styles.itemControl}>
                     <div className={styles.radioRow} role="radiogroup" aria-label="评审类型">
                       <label className={styles.radio}>
                         <input
                           type="radio"
                           name="review-model"
                           checked={reviewModel === 1}
                           onChange={() => switchModel(1)}
                         />
                         <span>项目评审</span>
                       </label>
                       <label className={styles.radio}>
                         <input
                           type="radio"
                           name="review-model"
                           checked={reviewModel === 2}
                           onChange={() => switchModel(2)}
                         />
                         <span>部门评审</span>
                       </label>
                     </div>
                   </div>
                 </div>

                 {reviewModel === 1 ? (
                   <div data-dialog-field="" className={styles.item}>
                     <label data-dialog-part="label" className={styles.itemLabel}>
                       项目名称 <span className={styles.req}>*</span>
                     </label>
                     <div className={styles.itemControl}>
                       <ProjectPicker
                         value={project}
                         onChange={(p) => {
                           setChosenProject(p);
                           clearFieldError('project');
                         }}
                       />
                       <span className={styles.itemError}>{fieldErrors.project || ''}</span>
                     </div>
                   </div>
                 ) : null}
                 <div data-dialog-field="" className={styles.item}>
                   <label data-dialog-part="label" className={styles.itemLabel}>
                     评审名称 <span className={styles.req}>*</span>
                   </label>
                   <div className={styles.itemControl}>
                     <div className={styles.inlineRow}>
                       {usesReviewTemplate ? (
                         <select
                           aria-label="评审名称"
                           className={`${styles.select} ${!selectedTemplate ? styles.emptySelect : ''}`}
                           value={selectedTemplate ? JSON.stringify(selectedTemplate) : ''}
                           onChange={(e) => {
                             const v = e.target.value;
                             setSelectedTemplate(v ? JSON.parse(v) : null);
                             clearFieldError('reviewName');
                           }}
                           disabled={!reviewTemplates.length}
                         >
                           {!reviewTemplates.length ? (
                             <option value="">{project ? '无可用评审名称' : '请先选择项目'}</option>
                           ) : (
                             <>
                               <option value="">请选择评审名称</option>
                               {reviewTemplates.map((t, i) => (
                                 <option key={i} value={JSON.stringify(t)}>
                                   {t.reviewname_cn ?? t.reviewname ?? `模板 ${i + 1}`}
                                 </option>
                               ))}
                             </>
                           )}
                         </select>
                       ) : (
                         <input
                           data-dialog-control=""
                           className={styles.input}
                           placeholder="请输入评审名称"
                           value={reviewNameText}
                           onChange={(e) => {
                             setReviewNameText(e.target.value);
                             clearFieldError('reviewName');
                           }}
                           maxLength={32}
                         />
                       )}
                       <CustomSelect
                         className={styles.subtypeInline}
                         triggerClassName={styles.subtypeTrigger}
                         value={subtype}
                         options={REVIEW_SUBTYPES}
                         disabled={submitting || uploading}
                         ariaLabel="评审子类型"
                         onChange={(value) => {
                           switchSubtype(value);
                           setSelectedOverviewFile('');
                           clearFieldError('upload');
                         }}
                       />
                     </div>
                     <span className={styles.itemError}>{fieldErrors.reviewName || ''}</span>
                   </div>
                 </div>
               </>
             )}

             <div data-dialog-field="" className={styles.item}>
               <label data-dialog-part="label" className={styles.itemLabel}>
                 预计结束日期 <span className={styles.req}>*</span>
               </label>
               <div className={styles.itemControl}>
                 {isUpdate ? (
                   <input
                     data-dialog-control=""
                     className={styles.input}
                     value={endtime ? endtime.replace('T', ' ') : ''}
                     disabled
                     readOnly
                   />
                 ) : (
                   <DateTimePicker
                     value={endtime}
                     onChange={(v) => {
                       setEndtime(v);
                       clearFieldError('endtime');
                     }}
                     placeholder="请选择预计结束时间"
                   />
                 )}
                 <span className={styles.itemError}>{fieldErrors.endtime || ''}</span>
               </div>
             </div>

             {/* 更新评审信息提交 reviewEdit、不动稿件：隐藏整个稿件上传区域。
                       更新评审稿时该区域仍显示，走 reUploadManuscript + reUploadConfirm。 */}
             {mode !== 'update-info' ? (
               <div data-dialog-field="" className={styles.item}>
                 <label data-dialog-part="label" className={styles.itemLabel}>
                   评审稿 <span className={styles.req}>*</span>
                 </label>
                 <div className={styles.itemControl}>
                   <div className={styles.uploadArea}>
                     {/* 评审稿来源切换：来自当前项目 / 上传 */}
                     {!overviewWorkspaceId && <div className={styles.sourceToggle} role="group" aria-label="评审稿选择">
                       <button
                         type="button"
                         aria-pressed={manuscriptSource === 'project'}
                         className={`${styles.sourceBtn} ${manuscriptSource === 'project' ? styles.sourceBtnActive : ''}`}
                         onClick={() => {
                           setManuscriptSource('project');
                           clearFieldError('upload');
                         }}
                       >
                         来自当前任务
                       </button>
                       <button
                         type="button"
                         aria-pressed={manuscriptSource === 'upload'}
                         className={`${styles.sourceBtn} ${manuscriptSource === 'upload' ? styles.sourceBtnActive : ''}`}
                         onClick={() => {
                           setManuscriptSource('upload');
                           clearFieldError('upload');
                         }}
                       >
                         上传
                       </button>
                     </div>}
                     {manuscriptSource === 'project' ? (
                       <div className={styles.uploadFileRow}>
                         {overviewFileOptions.length > 1 ? (
                           <select
                             aria-label={t('workspaceOverview.selectSource')}
                             className={styles.select}
                             value={selectedOverviewFile}
                             disabled={submitting}
                             onChange={(event) => {
                               setSelectedOverviewFile(event.target.value);
                               clearFieldError('upload');
                             }}
                           >
                             <option value="">{t('workspaceOverview.selectSource')}</option>
                             {overviewFileOptions.map(file => (
                               <option key={file.id} value={file.id}>{file.name} · {file.path}</option>
                             ))}
                           </select>
                         ) : (
                           <span className={styles.uploadFileName}>
                             {overviewWorkspaceId ? overviewFileOptions[0]?.name ?? t('workspaceOverview.reviewArchive') : projectZipName}
                           </span>
                         )}
                         {exporting ? <span className={styles.acSpinner} /> : null}
                       </div>
                     ) : (
                       <UploadArea
                         subtype={effectiveSubtype}
                         uploading={uploading}
                         uploadInfo={isManuscriptUpdate ? reUploadInfo : uploadInfo}
                         onPick={isManuscriptUpdate ? handleReUpload : handleUpload}
                         onRemove={() =>
                           isManuscriptUpdate ? setReUploadInfo(null) : setUploadInfo(null)
                         }
                       />
                     )}
                   </div>
                   <span
                     className={`${styles.itemError} ${styles.uploadError}${fieldErrors.upload ? ' od-tooltip' : ''}`}
                     role={fieldErrors.upload ? 'alert' : undefined}
                     data-tooltip-align="start"
                     onPointerOverCapture={event => {
                       const label = event.currentTarget;
                       if (fieldErrors.upload && label.scrollWidth > label.clientWidth) {
                         label.dataset.tooltip = fieldErrors.upload;
                       } else {
                         delete label.dataset.tooltip;
                       }
                     }}
                   >{fieldErrors.upload || ''}</span>
                 </div>
               </div>
             ) : null}
             {mode === 'create' && subtype === HTML_REVIEW_TYPE ? (
               <div data-dialog-field="" className={styles.item}>
                 <label data-dialog-part="label" className={styles.itemLabel}>
                   评审稿类型
                 </label>
                 <div className={styles.itemControl}>
                   <div className={styles.radioRow} role="radiogroup" aria-label="评审稿类型">
                     <label className={styles.radio}>
                       <input
                         type="radio"
                         name="html-review-carrier"
                         checked={carrierType === 'web'}
                         onChange={() => {
                           setCarrierType('web');
                           setUploadInfo(null);
                           clearFieldError('upload');
                         }}
                       />
                       <span>Web</span>
                     </label>
                     <label className={styles.radio}>
                       <input
                         type="radio"
                         name="html-review-carrier"
                         checked={carrierType === 'h5'}
                         onChange={() => {
                           setCarrierType('h5');
                           setUploadInfo(null);
                           clearFieldError('upload');
                         }}
                       />
                       <span>H5</span>
                     </label>
                   </div>
                   {carrierType === 'h5' ? (
                     <select
                       aria-label="H5尺寸"
                       className={styles.select}
                       value={h5Size}
                       onChange={(e) => {
                         setH5Size(e.target.value);
                         setUploadInfo(null);
                         clearFieldError('upload');
                       }}
                     >
                       {HTML_REVIEW_H5_SIZES.map((size) => (
                         <option key={size.value} value={size.value}>
                           {size.label}
                         </option>
                       ))}
                     </select>
                   ) : null}
                 </div>
               </div>
             ) : null}
             <div data-dialog-field="" className={`${styles.item} ${styles.remarks}`}>
               <label data-dialog-part="label" className={styles.itemLabel}>
                 备注
               </label>
               <div className={styles.itemControl}>
                 <textarea
                   data-dialog-control=""
                   className={styles.textarea}
                   placeholder="请输入备注"
                   value={content}
                   onChange={(e) => setContent(e.target.value)}
                 />
               </div>
             </div>
           </section>
           <section className={styles.formColumn} aria-label="评审人员">
             <div data-dialog-field="" className={styles.item}>
               <label data-dialog-part="label" className={styles.itemLabel}>
                 作者 <span className={styles.req}>*</span>
               </label>
               <div className={styles.itemControl}>
                 {isUpdate ? (
                   <input
                     data-dialog-control=""
                     className={styles.input}
                     value={author.map((p) => p.name).join('、')}
                     disabled
                     readOnly
                   />
                 ) : (
                   <PersonPicker
                     compact
                     selectionRows={1}
                     selected={author}
                     onChange={(p) => {
                       setAuthor(p);
                       clearFieldError('author');
                       syncAuthorLeaderErrors(p, mainjudge);
                     }}
                     ariaLabel="作者"
                     placeholder="输入关键字检索"
                     multiple
                   />
                 )}
                 <span className={styles.itemError}>{fieldErrors.author || ''}</span>
               </div>
             </div>
             <div data-dialog-field="" className={styles.item}>
               <label data-dialog-part="label" className={styles.itemLabel}>
                 评审组长 <span className={styles.req}>*</span>
               </label>
               <div className={styles.itemControl}>
                 {isUpdate ? (
                   <input
                     data-dialog-control=""
                     className={styles.input}
                     value={mainjudge.map((p) => p.name).join('、')}
                     disabled
                     readOnly
                   />
                 ) : (
                   <PersonPicker
                     compact
                     selected={mainjudge}
                     onChange={(p) => {
                       setMainjudge(p);
                       clearFieldError('mainjudge');
                       syncAuthorLeaderErrors(author, p);
                     }}
                     ariaLabel="评审组长"
                     placeholder="输入关键字检索"
                     multiple={false}
                   />
                 )}
                 <span className={styles.itemError}>{fieldErrors.mainjudge || ''}</span>
               </div>
             </div>
             {/* 更新评审稿只改稿件，人员/抄送区域整体隐藏。 */}
             {!isManuscriptUpdate ? (
               <>
                 <div data-dialog-field="" className={styles.item}>
                   <label data-dialog-part="label" className={styles.itemLabel}>
                     核心评委 <span className={styles.req}>*</span>
                   </label>
                   <div className={styles.itemControl}>
                     <PersonPicker
                       compact
                       selected={coreReviewers}
                       onChange={(p) => {
                         setCoreReviewers(p);
                         clearFieldError('coreReviewers');
                       }}
                       ariaLabel="核心评委"
                       placeholder="输入关键字检索"
                       multiple
                     />
                     <span className={styles.itemError}>{fieldErrors.coreReviewers || ''}</span>
                   </div>
                 </div>
                 <div data-dialog-field="" className={styles.item}>
                   <label data-dialog-part="label" className={styles.itemLabel}>
                     团队评委
                   </label>
                   <div className={styles.itemControl}>
                     <PersonPicker
                       compact
                       selected={judgelist}
                       onChange={setJudgelist}
                       ariaLabel="团队评委"
                       placeholder="输入关键字检索"
                       multiple
                     />
                   </div>
                 </div>
               </>
             ) : null}
             {/* 抄送人员：新建 / 更新评审信息可改；更新评审稿不动人员。 */}
             {!isManuscriptUpdate ? (
               <div data-dialog-field="" className={styles.item}>
                 <label data-dialog-part="label" className={styles.itemLabel}>
                   抄送人员
                 </label>
                 <div className={styles.itemControl}>
                   <PersonPicker
                     compact
                     selected={addPersonList}
                     onChange={setAddPersonList}
                     ariaLabel="抄送人员"
                     placeholder="输入关键字检索"
                     multiple
                   />
                 </div>
               </div>
             ) : null}
           </section>
         </div>
       </div>

       <div data-dialog-part="footer" className={styles.foot}>
         <span className={`${styles.footMsg} ${error ? styles.footMsgErr : ''}`}>{error || ''}</span>
         <div data-dialog-part="actions" className={styles.footActions}>
           <button type="button" className={styles.btn} onClick={onClose} disabled={submitting}>
             取消
           </button>
           <button
             type="button"
             className={`${styles.btn} ${styles.btnPrimary}`}
             onClick={() => void handleSubmit()}
             disabled={probing || Boolean(reviewLookupError) || submitting || uploading || !canSubmitMode || (needsOverviewFile && loadingOverviewFiles)}
           >
             {exporting || submitting ? loadingLabel : '确定'}
           </button>
         </div>
       </div>
       {(submitting || exporting || probing) && (
         <div className={styles.loadingOverlay} role="status">
           <span className={styles.loadingSpinner} />
           <div className={styles.loadingText}>
             {loadingLabel}
             {showReviewDownloadHint && <span className={styles.loadingHint}>{t('workspaceOverview.reviewDownloadHint')}</span>}
           </div>
         </div>
       )}
     </div>
   </div>,
  portalHost ?? document.body,
 );
}

/**
 * 项目选择器：输入框 + 防抖查 /api/hik/uedro/projectList，选中后回填项目对象。
 *
 * 对齐原站 el-autocomplete：聚焦即查（空关键字取默认列表），change 后防抖重查，
 * props.value=projShow（"（projNum）projName" 展示串），选中后取回 projNum/projName/projManager。
 */
function ProjectPicker({
  value,
  onChange,
}: {
  value: Project | null;
  onChange: (p: Project | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [results, setResults] = useState<Project[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  // 输入框是否聚焦：聚焦后即使关键字为空也查询默认项目列表。
  const [focused, setFocused] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const aliveRef = useRef(true);
  const reqIdRef = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  useEffect(() => {
    aliveRef.current = true;
    // 聚焦后（含空关键字）或有关键字时才查询；输入 change 后随 debounced 重查。
    if (!focused && !debounced) {
      setResults([]);
      return;
    }
    const reqId = ++reqIdRef.current;
    setLoading(true);
    searchReviewProjects(debounced)
      .then((list) => {
        if (!aliveRef.current || reqId !== reqIdRef.current) return;
        setResults(list);
        setActiveIdx(0);
        setOpen(true);
      })
      .catch(() => {
        if (!aliveRef.current) return;
        setResults([]);
      })
      .finally(() => {
        if (aliveRef.current && reqId === reqIdRef.current) setLoading(false);
      });
    return () => {
      aliveRef.current = false;
    };
  }, [debounced, focused]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  function projShow(p: Project): string {
    return `（${p.projNum}）${p.projName}`;
  }

  function pick(p: Project) {
    onChange(p);
    setQuery('');
    setResults([]);
    setOpen(false);
  }

  const display = value ? projShow(value) : query;

  return (
    <div className={styles.acWrap} ref={wrapRef}>
      <input
        className={styles.acInput}
        placeholder="请输入项目名称"
        value={display}
        onChange={(e) => {
          setQuery(e.target.value);
          if (value || !query) onChange(null);
        }}
        onFocus={() => {
          setFocused(true);
          if (results.length) setOpen(true);
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (!open || !results.length) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActiveIdx((i) => Math.min(i + 1, results.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActiveIdx((i) => Math.max(i - 1, 0));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            const p = results[activeIdx];
            if (p) pick(p);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
      />
      {loading ? <span className={styles.acSpinner} /> : null}
      {open && (debounced || focused) ? (
        <div className={styles.acDropdown}>
          {!results.length ? (
            <div className={styles.acEmpty}>无匹配项目</div>
          ) : (
            results.map((p, i) => (
              <button
                key={p.projNum ?? i}
                type="button"
                className={`${styles.acItem} ${i === activeIdx ? styles.acItemActive : ''}`}
                onMouseEnter={() => setActiveIdx(i)}
                // mousedown 触发早于 input 的 blur（preventDefault 阻止失焦），
                // 避免 blur 清空 results 后 click 选不中。
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(p);
                }}
              >
                <span className={styles.acItemName}>{projShow(p)}</span>
                {p.projManager ? (
                  <span className={styles.acItemSub}>项目经理：{p.projManager}</span>
                ) : null}
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}

/** 评审稿上传区：拖拽 / 点击选文件，上传中显 spinner，成功后显文件名 + 替换。 */
function UploadArea({
  subtype,
  uploading,
 uploadInfo,
 onPick,
 onRemove,
}: {
  subtype: string;
  uploading: boolean;
  /** 新建走 uploadInfo，更新评审稿走 reUploadInfo，两者只需 manuscriptId / fileName。 */
  uploadInfo: { manuscriptId?: string; fileName?: string } | null;
  onPick: (file: File) => void;
  onRemove: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const hint = SUBTYPE_UPLOAD_HINT[subtype] ?? '请上传评审稿';

  function handleFiles(files: FileList | null) {
    const f = files?.[0];
    if (!f) return;
    onPick(f);
  }

 if (uploadInfo?.manuscriptId && !uploading) {
   const name = uploadInfo.fileName || uploadInfo.manuscriptId;
   return (
      <div className={styles.uploadFileRow}>
        <span className={styles.uploadFileName}>{name}</span>
        <button
          type="button"
          className={styles.uploadReplace}
          onClick={() => inputRef.current?.click()}
        >
         替换
       </button>
       <button
         type="button"
         className={styles.uploadReplace}
         onClick={onRemove}
       >
         删除
       </button>
       <input
          ref={inputRef}
          type="file"
           accept={subtype === HTML_REVIEW_TYPE ? '.zip' : undefined}
          style={{ display: 'none' }}
          onChange={(e) => handleFiles(e.target.files)}
        />
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        className={styles.uploadDrop}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          handleFiles(e.dataTransfer.files);
        }}
        disabled={uploading}
      >
        {uploading ? (
          <>
            <span className={styles.acSpinner} />
            <span>上传中…</span>
          </>
        ) : (
          <>
            <span className={styles.uploadIcon}>⬆</span>
            <span>{hint}</span>
            <span>点击或拖拽文件到此处</span>
          </>
        )}
      </button>
      <input
        ref={inputRef}
        type="file"
           accept={subtype === HTML_REVIEW_TYPE ? '.zip' : undefined}
        style={{ display: 'none' }}
        onChange={(e) => handleFiles(e.target.files)}
      />
    </>
  );
}

/**
 * 自定义日期时间选择器：日历面板 + 时分下拉，替代原生 datetime-local。
 *
 * 值格式与原生 datetime-local 一致（`YYYY-MM-DDTHH:mm`），所以 endtime
 * 状态、endtimeForSubmit 转换、提交体都不用改。
 *
 * 约束：只能选今天及以后的日期。今天之前的日期在面板里置灰禁用；
 * 月份导航在"上个月会早于本月"时禁用上翻按钮。
 */
function DateTimePicker({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  // 面板展示的年月（默认从当前 value 或今天开始）。
  const initial = value ? new Date(value) : new Date();
  const [viewYear, setViewYear] = useState(initial.getFullYear());
  const [viewMonth, setViewMonth] = useState(initial.getMonth()); // 0-11
  // 临时选中的日期 + 时分，确定后才回写。
  const [pickDate, setPickDate] = useState<Date | null>(value ? new Date(value) : null);
  const [pickHour, setPickHour] = useState(value ? new Date(value).getHours() : 23);
  const [pickMin, setPickMin] = useState(value ? new Date(value).getMinutes() : 59);

  // 打开时同步临时状态到当前 value。
  useEffect(() => {
    if (!open) return;
    const d = value ? new Date(value) : null;
    if (d) {
      setViewYear(d.getFullYear());
      setViewMonth(d.getMonth());
      setPickDate(d);
      setPickHour(d.getHours());
      setPickMin(d.getMinutes());
    } else {
      const now = new Date();
      setViewYear(now.getFullYear());
      setViewMonth(now.getMonth());
      setPickDate(null);
      setPickHour(23);
      setPickMin(59);
    }
  }, [open, value]);

  // 点外部收起。
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  // 今天 00:00 作为"最早可选"基准。
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const pad = (n: number) => String(n).padStart(2, '0');
  function fmt(d: Date) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  // 月份网格：返回 42 格（6 行 × 7 列），含上月末几天 + 本月 + 下月初几天。
  function buildDays(): Date[] {
    const first = new Date(viewYear, viewMonth, 1);
    const startDay = first.getDay(); // 0=周日
    const gridStart = new Date(viewYear, viewMonth, 1 - startDay);
    const days: Date[] = [];
    for (let i = 0; i < 42; i++) {
      days.push(new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + i));
    }
    return days;
  }

  const days = buildDays();
  const monthLabel = `${viewYear} 年 ${viewMonth + 1} 月`;

  // 上翻是否禁用：若上个月的最后一天 < 今天，则不允许翻到上个月。
  const prevDisabled = new Date(viewYear, viewMonth, 0) < todayStart;

  function prevMonth() {
    if (prevDisabled) return;
    const d = new Date(viewYear, viewMonth - 1, 1);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
  }
  function nextMonth() {
    const d = new Date(viewYear, viewMonth + 1, 1);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
  }

  function isSameDay(a: Date | null, b: Date) {
    if (!a) return false;
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function selectDay(d: Date) {
    // 保留已选时分；若未选过分则用 23:59。
    const nd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), pickHour, pickMin);
    setPickDate(nd);
  }

  function confirm() {
    if (!pickDate) return;
    const d = new Date(pickDate.getFullYear(), pickDate.getMonth(), pickDate.getDate(), pickHour, pickMin);
    onChange(fmt(d));
    setOpen(false);
  }

  // 触发器展示文本。
  const displayText = value ? (() => {
    const d = new Date(value);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  })() : '';

  const hours = Array.from({ length: 24 }, (_, i) => i);
  const mins = Array.from({ length: 60 }, (_, i) => i);

  return (
    <div className={styles.dtpWrap} ref={wrapRef}>
      <button
        type="button"
        className={styles.dtpTrigger}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={styles.dtpTriggerIcon}>
          {/* 日历图标 */}
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="3" width="12" height="11" rx="1.5" />
            <path d="M2 6h12M5 1.5v3M11 1.5v3" />
          </svg>
        </span>
        <span className={`${styles.dtpTriggerText} ${!displayText ? styles.dtpTriggerPlaceholder : ''}`}>
          {displayText || placeholder || '请选择日期时间'}
        </span>
        {value ? (
          <span
            className={styles.dtpTriggerClear}
            role="button"
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              onChange('');
              setPickDate(null);
            }}
          >
            ✕
          </span>
        ) : null}
      </button>
      {open ? (
        <div className={styles.dtpPanel}>
          <div className={styles.dtpHead}>
            <button
              type="button"
              className={styles.dtpNavBtn}
              onClick={prevMonth}
              disabled={prevDisabled}
              aria-label="上个月"
            >
              ‹
            </button>
            <span className={styles.dtpHeadLabel}>{monthLabel}</span>
            <button
              type="button"
              className={styles.dtpNavBtn}
              onClick={nextMonth}
              aria-label="下个月"
            >
              ›
            </button>
          </div>
          <div className={styles.dtpWeekdays}>
          {['日', '一', '二', '三', '四', '五', '六'].map((w) => (
            <span key={w} className={styles.dtpWeekday}>{w}</span>
          ))}
          </div>
          <div className={styles.dtpDays}>
          {days.map((d, i) => {
            const isOther = d.getMonth() !== viewMonth;
            const before = d < todayStart;
            const isToday = isSameDay(todayStart, d);
            const selected = isSameDay(pickDate, d);
            const cls = [
              styles.dtpDay,
              isOther ? styles.dtpDayOther : '',
              isToday ? styles.dtpToday : '',
              selected ? styles.dtpSelected : '',
            ].filter(Boolean).join(' ');
            return (
              <button
                key={i}
                type="button"
                className={cls}
                disabled={before}
                onClick={() => selectDay(d)}
              >
                {d.getDate()}
              </button>
            );
          })}
          </div>
          <div className={styles.dtpTime}>
            <span className={styles.dtpTimeLabel}>时间</span>
            <select
              className={styles.dtpTimeSelect}
              value={pickHour}
              onChange={(e) => setPickHour(Number(e.target.value))}
            >
              {hours.map((h) => (
                <option key={h} value={h}>{pad(h)}</option>
              ))}
            </select>
            <span className={styles.dtpColon}>:</span>
            <select
              className={styles.dtpTimeSelect}
              value={pickMin}
              onChange={(e) => setPickMin(Number(e.target.value))}
            >
              {mins.map((m) => (
                <option key={m} value={m}>{pad(m)}</option>
              ))}
            </select>
          </div>
          <div className={styles.dtpFoot}>
            <button
              type="button"
              className={styles.dtpFootBtn}
              onClick={() => setOpen(false)}
            >
              取消
            </button>
            <button
              type="button"
              className={`${styles.dtpFootBtn} ${styles.dtpFootBtnPrimary}`}
              onClick={confirm}
              disabled={!pickDate}
            >
              确定
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
