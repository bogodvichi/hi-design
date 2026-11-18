import type { Express } from 'express';
import {
  IRDMS_BASE,
  IRDMS_CURRENT_USER_URL,
  IrdmsUnauthorizedError,
  ensureIrdmsSession,
  irdmsGet,
  irdmsPost,
  irdmsFormPost,
} from '../../../http/hik_logins/irdms.js';
import { readSsoConfigFile, type SsoSession } from '../../../http/hik_logins/hicoo.js';

/**
 * IRDMS 业务路由。
 *
 * 所有 IRDMS 上游请求统一走 `irdmsGet` / `irdmsPost`：会话守卫先复用
 * hicoo SSO 换到的 IRDMS cookies，失效时自动用 CAS 重建并重试一次。
 */

export interface RegisterHikIrdmsRoutesDeps {
  dataDir: string;
  sendApiError: (...args: any[]) => any;
}

/** 项目列表查询接口。 */
const IRDMS_PROJECT_LIST_URL = `${IRDMS_BASE}/webApi/irdms-view-pm/view/projectList/getProjectList`;

/** 项目详情查询接口，上游要求项目编号放在 `projnum` query 参数里。 */
const IRDMS_PROJECT_INFO_URL = `${IRDMS_BASE}/webApi/projectoverview/tIpdPmProject/getProjectInfoByNum`;

/** 项目团队树接口，上游使用 projNum / field 两个表单字段。 */
const IRDMS_TEAM_GROUP_TREE_URL = `${IRDMS_BASE}/webApi/irdms-team/team/getProjTeamGroupTree2`;

/** 项目列表查询默认参数，对齐 IRDMS 前端「项目列表」页请求体。 */
const IRDMS_PROJECT_LIST_DEFAULTS: Record<string, unknown> = {
  belongTo: 'pm_proList',
  radio: '',
  searchText: '',
  projTypeArr: [
    'PD', 'TD', 'PM', 'TM', 'PC', 'PI', 'PO', 'PR', 'PB', 'SD', 'SC',
    'BT_PROJECT', 'IT_PROJECT', 'PZ', 'BI_PROJECT', 'PJ', 'PL', 'MR', 'SP',
  ],
  labelList: [],
  projScope: '',
  statusArr: ['INP'],
  projManager: '',
  dev: '',
  ba: '',
  coreTeam: '',
  generalTeam: '',
  groupLeader: '',
  planStart: [], planStart1: '', planStart2: '',
  planEnd: [], planEnd1: '', planEnd2: '',
  realStart: [], realStart1: '', realStart2: '',
  realEnd: [], realEnd1: '', realEnd2: '',
  projStageCode: '',
  prodLineArr: [], prodLine: '', prodSeriesNum: '',
  departmentArr: [], department: '', depts: '', deptArr: [],
  sa: '',
  projectSubType: '', projectCategory: '', projectSource: '',
  updateTime1: '', updateTime2: '',
  sort: '', order: 'DESC',
  rows: 30, page: 1,
  projNums: '', allProject: '', memberDept: '', filterText: '',
  resourceSubCategorys: '',
  detailStatus: 'NORMAL,RISK,DELAY',
};

/** ISO 周数（周一为一周起点，含首个周四的周为第 1 周）。 */
function isoWeekNumber(date: Date): number {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
}

/**
 * 合并调用方参数与上游默认查询条件，并补齐派生字段：
 * projType/status 由对应数组转逗号串，week/time 为缓存戳。
 * 调用方只需传需要覆盖的字段（如 depts / page / rows / searchText）。
 */
function textValue(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function readEmpid(value: unknown): string {
  if (!value || typeof value !== 'object') return '';
  return textValue((value as { empid?: unknown }).empid);
}

/** empid 优先取 hicoo 用户信息，其次回退到建立 IRDMS 会话时缓存的用户信息。 */
function readSessionEmpid(session?: SsoSession | null): string {
  const useInfo = (session?.irdms?.useInfo ?? null) as { userInfo?: unknown } | null;
  return readEmpid(session?.userInfo) || readEmpid(useInfo) || readEmpid(useInfo?.userInfo);
}

export function buildIrdmsProjectListPayload(
  body: unknown,
  session?: SsoSession | null,
): Record<string, unknown> {
  const input = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const payload: Record<string, unknown> = { ...IRDMS_PROJECT_LIST_DEFAULTS, ...input };
  const explicitAllProject = typeof input.allProject === 'string' ? input.allProject.trim() : undefined;
  payload.allProject = explicitAllProject ?? readSessionEmpid(session) ?? '';
  if (!payload.projType && Array.isArray(payload.projTypeArr)) {
    payload.projType = (payload.projTypeArr as unknown[]).join(',');
  }
  if (!payload.status && Array.isArray(payload.statusArr)) {
    payload.status = (payload.statusArr as unknown[]).join(',');
  }
  if (payload.week === undefined || payload.week === null || payload.week === '') {
    payload.week = Date.now();
  }
  if (!payload.time) {
    const now = new Date();
    payload.time = `${now.getFullYear()}-${isoWeekNumber(now)}`;
  }
  return payload;
}

export interface IrdmsTeamMember {
  id: string;
  name: string;
  englishName: string;
  chineseName: string;
  email?: string;
  groupName: string;
  source: 'irdms';
}

function irdmsText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function irdmsMemberName(englishName: string, chineseName: string): string {
  if (chineseName) return chineseName;
  return englishName || chineseName;
}

function irdmsMemberIsActive(person: any): boolean {
  return person.userstatus !== 0 && irdmsText(person.userstatus) !== '0';
}

/**
 * 将上游团队树压平成去重后的项目成员。同一人在多个小组出现时保留首次
 * 看到的小组；后续 HDW 只需要 username / displayname / email。
 */
export function extractIrdmsTeamMembers(upstream: unknown): IrdmsTeamMember[] {
  const data = (upstream as { data?: { teamList?: unknown } } | null)?.data;
  if (!data || !Array.isArray(data.teamList)) return [];

  const byIdentity = new Map<string, IrdmsTeamMember>();
  const visitTeam = (team: any): void => {
    if (!team || typeof team !== 'object') return;
    const groupName = irdmsText(team.teamName) || irdmsText(team.groupTypeI18n);
    const people = [
      ...(Array.isArray(team.groupLeaderList) ? team.groupLeaderList : []),
      ...(Array.isArray(team.groupMemberList) ? team.groupMemberList : []),
    ];
    for (const person of people) {
      if (!person || typeof person !== 'object') continue;
      if (!irdmsMemberIsActive(person)) continue;
      const englishName = irdmsText(person.username);
      const chineseName = irdmsText(person.notesname);
      const email = irdmsText(person.userinmail) || undefined;
      const identity = irdmsText(person.empid) || englishName || email;
      if (!identity || byIdentity.has(identity)) continue;
      byIdentity.set(identity, {
        id: identity,
        name: irdmsMemberName(englishName, chineseName),
        englishName,
        chineseName,
        ...(email ? { email } : {}),
        groupName,
        source: 'irdms',
      });
    }
    if (Array.isArray(team.children)) team.children.forEach(visitTeam);
  };
  data.teamList.forEach(visitTeam);
  return [...byIdentity.values()];
}

function readIrdmsProjectId(req: any): string | null {
  const bodyValue = req.body && typeof req.body === 'object' ? req.body.irdmsProjectId : undefined;
  const queryValue = req.query.irdmsProjectId;
  const value = typeof bodyValue === 'string'
    ? bodyValue
    : Array.isArray(queryValue)
      ? queryValue[0]
      : queryValue;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function registerHikIrdmsRoutes(app: Express, deps: RegisterHikIrdmsRoutesDeps): void {
  const { dataDir, sendApiError } = deps;

  /**
   * GET /api/hik/irdms/test — IRDMS 连通性测试。
   *
   * 请求上游 getCurrentUserInfo，返回网络层结果（状态码 / 耗时 / 响应体）。
   * 本地 hicoo SSO 未登录或 CASTGC 失效时 401。
   */
  app.get('/api/hik/irdms/test', async (_req, res) => {
    const url = `${IRDMS_CURRENT_USER_URL}?_t=${Math.floor(Date.now() / 1000)}`;
    try {
      const started = Date.now();
      const result = await irdmsGet(dataDir, url);
      const elapsedMs = Date.now() - started;
      let parsed: unknown = null;
      let isJson = false;
      try {
        parsed = JSON.parse(result.body);
        isJson = true;
      } catch {
        // 非 JSON（如网关 HTML 报错页）原样透传，便于排查。
      }
      return res.json({
        ok: result.status >= 200 && result.status < 300,
        status: result.status,
        elapsedMs,
        url: result.finalUrl,
        contentType: result.contentType,
        isJson,
        body: isJson ? parsed : result.body,
      });
    } catch (err: any) {
      if (err instanceof IrdmsUnauthorizedError) {
        return sendApiError(res, 401, 'UNAUTHORIZED', err.message);
      }
      return sendApiError(res, 502, 'BAD_GATEWAY', 'irdms probe failed: ' + (err?.message || String(err)));
    }
  });

  /**
   * POST /api/hik/irdms/projectList — IRDMS 项目列表查询。
   *
   * 透传上游 `POST /webApi/irdms-view-pm/view/projectList/getProjectList`，
   * 缺省参数自动补齐完整默认查询条件，返回上游 `{ ok, msg, data }`。
   */
  app.post('/api/hik/irdms/projectList', async (req, res) => {
    try {
      const session = await ensureIrdmsSession(dataDir);
      const payload = buildIrdmsProjectListPayload(req.body, readSsoConfigFile(dataDir));
      const result = await irdmsPost(dataDir, IRDMS_PROJECT_LIST_URL, payload, session.cookies);
      let upstream: any;
      try {
        upstream = JSON.parse(result.body);
      } catch {
        return sendApiError(res, 502, 'BAD_GATEWAY', 'irdms projectList bad response');
      }
      return res.json({
        ok: upstream?.code === '0' || upstream?.success === true,
        msg: upstream?.msg,
        data: upstream?.data,
        status: result.status,
      });
    } catch (err: any) {
      if (err instanceof IrdmsUnauthorizedError) {
        return sendApiError(res, 401, 'UNAUTHORIZED', err.message);
      }
      return sendApiError(res, 502, 'BAD_GATEWAY', 'irdms projectList failed: ' + (err?.message || String(err)));
    }
  });

  /**
   * POST /api/hik/irdms/projectInfo — IRDMS 项目详情查询。
   *
   * 调用方统一传 `irdmsProjectId`；转发前映射为上游要求的 `projnum`
   * query 参数。返回上游 `{ code, data, msg }` 的归一化结果。
   */
  app.post('/api/hik/irdms/projectInfo', async (req, res) => {
    const irdmsProjectId = readIrdmsProjectId(req);
    if (!irdmsProjectId) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'irdmsProjectId is required');
    }

    const url = new URL(IRDMS_PROJECT_INFO_URL);
    url.searchParams.set('projnum', irdmsProjectId);

    try {
      const result = await irdmsPost(dataDir, url.toString());
      let upstream: any;
      try {
        upstream = JSON.parse(result.body);
      } catch {
        return sendApiError(res, 502, 'BAD_GATEWAY', 'irdms projectInfo bad response');
      }

      const code = upstream?.code;
      return res.json({
        ok: upstream?.success === true || code === 0 || code === '0' || code === 200 || code === '200',
        msg: upstream?.msg ?? upstream?.message ?? '',
        data: upstream?.data,
        status: result.status,
      });
    } catch (err: any) {
      if (err instanceof IrdmsUnauthorizedError) {
        return sendApiError(res, 401, 'UNAUTHORIZED', err.message);
      }
      return sendApiError(res, 502, 'BAD_GATEWAY', 'irdms projectInfo failed: ' + (err?.message || String(err)));
    }
  });

  /**
   * POST /api/hik/irdms/teamGroupTree — IRDMS 项目团队树查询。
   *
   * 上游要求 FormData（实际为 urlencoded 表单）。返回值重构为成员列表，
   * 并用 source=irdms 标记来自 IRDMS 的初始成员。
   */
  app.post('/api/hik/irdms/teamGroupTree', async (req, res) => {
    const irdmsProjectId = readIrdmsProjectId(req);
    if (!irdmsProjectId) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'irdmsProjectId is required');
    }
    const bodyField = req.body && typeof req.body === 'object'
      ? (req.body as { field?: unknown }).field
      : undefined;
    const field = typeof bodyField === 'string' ? bodyField : '';

    try {
      const result = await irdmsFormPost(dataDir, IRDMS_TEAM_GROUP_TREE_URL, {
        projNum: irdmsProjectId,
        field,
      });
      let upstream: any;
      try {
        upstream = JSON.parse(result.body);
      } catch {
        return sendApiError(res, 502, 'BAD_GATEWAY', 'irdms teamGroupTree bad response');
      }

      const code = upstream?.code;
      return res.json({
        ok: upstream?.success === true || code === 0 || code === '0' || code === 200 || code === '200',
        msg: upstream?.msg ?? upstream?.message ?? '',
        data: { members: extractIrdmsTeamMembers(upstream) },
        status: result.status,
      });
    } catch (err: any) {
      if (err instanceof IrdmsUnauthorizedError) {
        return sendApiError(res, 401, 'UNAUTHORIZED', err.message);
      }
      return sendApiError(res, 502, 'BAD_GATEWAY', 'irdms teamGroupTree failed: ' + (err?.message || String(err)));
    }
  });
}
