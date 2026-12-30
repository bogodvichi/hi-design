'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const { createKnex } = require('../../utils/knex.js');
const { createTeamId, getTeamMemberId, getSharedSpaceTeamId } = require('../../utils/ids.js');
const { sendHiklinkMessage } = require('../../utils/hiklink.js');

const Controller = require('egg').Controller;
const execFileAsync = promisify(execFile);

// 允许的角色取值,owner 保留给创建者
const ALLOWED_ROLES = ['admin', 'member', 'guest'];
const DEFAULT_ROLE = 'member';

function normalizeIrdmsProjectRef(value) {
  if (typeof value === 'string') return value.trim() || null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return value.toString();
  return null;
}

function normalizeUsername(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

async function hasIrdmsAssociationConflict(trx, username, irdmsProjectId, excludedWorkspaceId) {
  const normalizedUsername = normalizeUsername(username);
  if (!normalizedUsername || !irdmsProjectId) return false;

  await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [
    `${normalizedUsername}:${irdmsProjectId}`,
  ]);

  let query = trx('workspace_members as m')
    .join('workspace_irdms_refs as ir', 'ir.workspace_id', 'm.workspace_id')
    .where('ir.irdms_project_id', irdmsProjectId)
    .whereRaw('LOWER(m.username) = ?', [normalizedUsername]);
  if (excludedWorkspaceId) {
    query = query.whereNot('m.workspace_id', excludedWorkspaceId);
  }
  const existing = await query.first('ir.workspace_id');
  return Boolean(existing);
}

async function mergeWorkspaceMembers(trx, workspaceId, members, now) {
  const existingMembers = await trx('workspace_members')
    .where({ workspace_id: workspaceId })
    .select('workspace_member_id', 'username');

  const incomingMembers = new Map();
  for (const member of members || []) {
    const username = normalizeUsername(member?.username);
    if (!username || incomingMembers.has(username)) continue;
    incomingMembers.set(username, {
      username,
      displayname: typeof member.displayname === 'string' ? member.displayname.trim() : '',
      email: typeof member.email === 'string' ? member.email.trim() : '',
      role: ALLOWED_ROLES.includes(member.role) ? member.role : DEFAULT_ROLE,
    });
  }

  const existingUsernames = new Set(
    existingMembers
      .map(existing => normalizeUsername(existing.username))
      .filter(Boolean),
  );

  const memberRows = [];
  for (const incoming of incomingMembers.values()) {
    if (existingUsernames.has(incoming.username)) continue;
    memberRows.push({
      workspace_id: workspaceId,
      workspace_member_id: getTeamMemberId(workspaceId, incoming.username),
      username: incoming.username,
      displayname: incoming.displayname || null,
      email: incoming.email || null,
      role: incoming.role,
      created_at: now,
      updated_at: now,
    });
  }
  if (memberRows.length > 0) {
    await trx('workspace_members').insert(memberRows);
  }

  return { memberCount: existingMembers.length + memberRows.length };
}

function normalizeGitRepositoryUrl(value) {
  if (typeof value !== 'string') return null;
  const repositoryUrl = value.trim();
  if (!repositoryUrl || repositoryUrl.length > 2048 || /\s/.test(repositoryUrl)) return null;

  if (/^https:\/\//i.test(repositoryUrl)) {
    let url;
    try {
      url = new URL(repositoryUrl);
    } catch {
      return null;
    }
    if (!url.hostname || url.username || url.password || url.search || url.hash) return null;
    const pathParts = url.pathname.split('/').filter(Boolean);
    return pathParts.length >= 2 ? repositoryUrl : null;
  }

  if (/^ssh:\/\//i.test(repositoryUrl)) {
    let url;
    try {
      url = new URL(repositoryUrl);
    } catch {
      return null;
    }
    if (!url.hostname || url.password || url.search || url.hash) return null;
    const pathParts = url.pathname.split('/').filter(Boolean);
    return pathParts.length >= 2 ? repositoryUrl : null;
  }

  // scp-like Git URLs: [user@]host:owner/repository.git
  const scpMatch = /^([^/@\s]+@)?([^/:@\s]+):([^/\\].*)$/.exec(repositoryUrl);
  if (!scpMatch) return null;
  const path = scpMatch[3];
  return path.split('/').filter(Boolean).length >= 2 ? repositoryUrl : null;
}

function normalizeGitBranchName(value) {
  if (typeof value !== 'string') return null;
  const branchName = value.trim();
  if (!branchName || branchName.length > 200) return null;
  if (/[\u0000-\u0020\u007f~^:?*[\]\\]/.test(branchName)) return null;
  if (branchName.startsWith('/') || branchName.endsWith('/')
    || branchName.startsWith('.') || branchName.endsWith('.')
    || branchName.includes('..') || branchName.includes('//')
    || branchName.includes('@{') || branchName === '@') return null;
  return branchName;
}

function parseGitLsRemoteOutput(output) {
  const branches = new Set();
  for (const line of String(output || '').split(/\r?\n/)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 2 || !columns[1].startsWith('refs/heads/')) continue;
    const branchName = columns[1].slice('refs/heads/'.length);
    if (normalizeGitBranchName(branchName)) branches.add(branchName);
  }
  return [...branches].sort((left, right) => left.localeCompare(right));
}

function normalizeGitRefId(value) {
  if (typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 64) return value.trim();
  return null;
}

function isGitRefId(value, expectedId) {
  return String(value) === String(expectedId);
}

function isGitRefDuplicateError(err) {
  const constraintName = typeof err?.constraint === 'string' ? err.constraint : '';
  const message = typeof err?.message === 'string' ? err.message : '';
  return err?.code === '23505'
    || constraintName === 'workspace_git_refs_pkey'
    || constraintName === 'workspace_git_refs_unique_key'
    || /duplicate key value violates unique constraint/i.test(message)
    || /UNIQUE constraint failed/i.test(message)
    || /workspace_git_refs_(pkey|unique_key)/.test(message);
}

class TeamController extends Controller {
  getKnex() {
    if (!this._knex) {
      this._knex = createKnex(this.app.config.db);
    }
    return this._knex;
  }

  async _runGitLsRemote(repositoryUrl) {
    const result = await execFileAsync('git', ['ls-remote', '--heads', repositoryUrl], {
      timeout: 10_000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=8',
      },
    });
    return parseGitLsRemoteOutput(result.stdout);
  }

  // 数据行由独立 id 定位；(workspace, url, branch) 只负责业务唯一性。
  async listGitRefs() {
    const { ctx } = this;
    const { workspace_id: workspaceId } = ctx.params;

    try {
      const refs = await this.getKnex()('workspace_git_refs')
        .where({ workspace_id: workspaceId })
        .orderBy([
          { column: 'git_url', order: 'asc' },
          { column: 'git_branch_name', order: 'asc' },
        ]);
      const repositoryCount = refs.length;
      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: { repository_count: repositoryCount, git_refs: refs },
      };
    } catch (err) {
      ctx.logger.error('Team listGitRefs error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 保存前校验业务唯一键；编辑时通过 git_ref_id 排除自身。
  async checkGitRef() {
    const { ctx } = this;
    const { workspace_id: workspaceId } = ctx.params;
    const gitUrl = normalizeGitRepositoryUrl(ctx.query.git_url);
    const branchName = normalizeGitBranchName(ctx.query.git_branch_name);
    const gitRefIdRaw = ctx.query.git_ref_id;
    const gitRefId = gitRefIdRaw == null || gitRefIdRaw === '' ? null : normalizeGitRefId(gitRefIdRaw);

    if (!workspaceId || !gitUrl || !branchName || (gitRefIdRaw != null && gitRefIdRaw !== '' && !gitRefId)) {
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: '缺少必要参数 git_url 或 git_branch_name，或参数格式不正确',
      };
      return;
    }

    try {
      const existing = await this.getKnex()('workspace_git_refs')
        .where({
          workspace_id: workspaceId,
          git_url: gitUrl,
          git_branch_name: branchName,
        })
        .first('id');
      const available = !existing
        || (gitRefId !== null && isGitRefId(existing.id, gitRefId));
      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: { available },
      };
    } catch (err) {
      ctx.logger.error('Team checkGitRef error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: 'Git 仓库配置校验失败，请稍后重试' };
    }
  }

  async addGitRef() {
    const { ctx } = this;
    const {
      workspace_id: workspaceId,
      operator_member_id: operatorId,
      git_url: gitUrlRaw,
      git_branch_name: branchNameRaw,
    } = ctx.request.body;
    const gitUrl = normalizeGitRepositoryUrl(gitUrlRaw);
    const branchName = normalizeGitBranchName(branchNameRaw);

    if (!workspaceId || !gitUrl || !branchName) {
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: '缺少必要参数 workspace_id、git_url 或 git_branch_name，或参数格式不正确',
      };
      return;
    }

    try {
      const check = await this._checkOperator(operatorId, workspaceId, ['owner', 'admin']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }
      const now = new Date();
      const inserted = await this.getKnex()('workspace_git_refs')
        .insert({
          workspace_id: workspaceId,
          git_url: gitUrl,
          git_branch_name: branchName,
          created_at: now,
          updated_at: now,
        }, ['id', 'workspace_id', 'git_url', 'git_branch_name', 'created_at', 'updated_at']);
      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: { git_ref: inserted[0] },
      };
    } catch (err) {
      ctx.logger.error('Team addGitRef error:', err);
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: isGitRefDuplicateError(err) ? '该仓库分支已配置' : err.message,
      };
    }
  }

  async updateGitRef() {
    const { ctx } = this;
    const {
      workspace_id: workspaceId,
      operator_member_id: operatorId,
      id: gitRefIdRaw,
      git_url: gitUrlRaw,
      git_branch_name: branchNameRaw,
    } = ctx.request.body;
    const gitRefId = normalizeGitRefId(gitRefIdRaw);
    const gitUrl = normalizeGitRepositoryUrl(gitUrlRaw);
    const branchName = normalizeGitBranchName(branchNameRaw);

    if (!workspaceId || !gitRefId || !gitUrl || !branchName) {
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: '缺少必要参数或参数格式不正确',
      };
      return;
    }

    try {
      const check = await this._checkOperator(operatorId, workspaceId, ['owner', 'admin']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }
      const now = new Date();
      const updated = await this.getKnex().transaction(async trx => {
        const existing = await trx('workspace_git_refs')
          .where({
            workspace_id: workspaceId,
            id: gitRefId,
          })
          .first();
        if (!existing) return [];
        return trx('workspace_git_refs')
          .where({
            workspace_id: workspaceId,
            id: gitRefId,
          })
          .update({
            git_url: gitUrl,
            git_branch_name: branchName,
            updated_at: now,
          }, ['id', 'workspace_id', 'git_url', 'git_branch_name', 'created_at', 'updated_at']);
      });

      if (updated.length === 0) {
        ctx.body = { code: -1, msg: 'FAIL', error: 'Git 仓库配置不存在' };
        return;
      }
      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: { git_ref: updated[0] },
      };
    } catch (err) {
      ctx.logger.error('Team updateGitRef error:', err);
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: isGitRefDuplicateError(err) ? '该仓库分支已配置' : err.message,
      };
    }
  }

  async deleteGitRef() {
    const { ctx } = this;
    const { workspace_id: workspaceId } = ctx.params;
    const body = ctx.request.body || {};
    const gitRefId = normalizeGitRefId(ctx.query.git_ref_id ?? body.git_ref_id);
    const { operator_member_id: operatorId } = ctx.query.operator_member_id
      ? ctx.query
      : body;

    if (!workspaceId || !gitRefId) {
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: '缺少必要参数 git_ref_id，或参数格式不正确',
      };
      return;
    }

    try {
      const check = await this._checkOperator(operatorId, workspaceId, ['owner', 'admin']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }
      const deleted = await this.getKnex()('workspace_git_refs')
        .where({
          workspace_id: workspaceId,
          id: gitRefId,
        })
        .del();
      if (deleted === 0) {
        ctx.body = { code: -1, msg: 'FAIL', error: 'Git 仓库配置不存在' };
        return;
      }
      ctx.body = { code: 0, msg: 'SUCCESS', data: { deleted: true } };
    } catch (err) {
      ctx.logger.error('Team deleteGitRef error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  async listGitBranches() {
    const { ctx } = this;
    const { workspace_id: workspaceId } = ctx.params;
    const gitUrl = normalizeGitRepositoryUrl(ctx.query.git_url);

    if (!workspaceId || !gitUrl) {
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: '缺少必要参数 git_url，或仓库地址格式不正确',
      };
      return;
    }

    try {
      const branches = await this._runGitLsRemote(gitUrl);
      ctx.body = { code: 0, msg: 'SUCCESS', data: { branches } };
    } catch (err) {
      ctx.logger.warn('Team listGitBranches error:', err.message);
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: '获取远程分支失败，请检查仓库地址和访问权限',
      };
    }
  }

  // 权限校验:操作者必须在指定团队中且角色符合要求
  async _checkOperator(memberId, workspaceId, allowedRoles) {
    if (!memberId) {
      return { error: '缺少必要参数 operator_member_id' };
    }
    const k = this.getKnex();
    const member = await k('workspace_members')
      .where({ workspace_member_id: memberId, workspace_id: workspaceId })
      .first();
    if (!member) {
      return { error: '操作者不在该团队中(无权限)' };
    }
    if (!this.ctx.state?.user?.username || member.username !== this.ctx.state.user.username) {
      return { error: '操作者与登录身份不一致' };
    }
    if (!allowedRoles.includes(member.role)) {
      return { error: '权限不足' };
    }
    return { member };
  }

  // 创建团队(支持创建的同时邀请成员)
  async add() {
    const { ctx } = this;
    const {
      workspace_name: workspaceNameRaw,
      owner_username: ownerUsernameRaw,
      owner_displayname: ownerDisplayname,
      owner_email: ownerEmail,
      members = [],
      irdms_project_id: irdmsProjectIdRaw,
      irdms_project_num: irdmsProjectNumRaw,
      description,
    } = ctx.request.body;
    const workspaceName = typeof workspaceNameRaw === 'string' ? workspaceNameRaw.trim() : workspaceNameRaw;
    const ownerUsername = typeof ownerUsernameRaw === 'string' ? ownerUsernameRaw.trim() : ownerUsernameRaw;

    if (!workspaceName || !ownerUsername) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_name 或 owner_username' };
      return;
    }

    const workspaceId = createTeamId();
    const now = new Date();
    const irdmsProjectId = normalizeIrdmsProjectRef(irdmsProjectIdRaw)
      || normalizeIrdmsProjectRef(irdmsProjectNumRaw);
    const irdmsDescription = typeof description === 'string' ? description.trim() : '';

    try {
      const result = await this.getKnex().transaction(async trx => {
        if (irdmsProjectId) {
          const associationUsername = normalizeUsername(ctx.state?.user?.username)
            || normalizeUsername(ownerUsername);
          const alreadyLinked = await hasIrdmsAssociationConflict(
            trx,
            associationUsername,
            irdmsProjectId,
          );
          if (alreadyLinked) return { irdmsAlreadyLinked: true };
        }

        // 1. 写入团队主表
        await trx('workspaces').insert({
          workspace_id: workspaceId,
          workspace_name: workspaceName,
          owner_username: ownerUsername,
          owner_displayname: ownerDisplayname || null,
          description: irdmsProjectId ? null : (irdmsDescription || null),
          created_at: now,
          updated_at: now,
        });

        // 2. 创建者作为 owner 成员写入成员表(member_id 由 team+username 确定性生成)
        const memberRows = [{
          workspace_id: workspaceId,
          workspace_member_id: getTeamMemberId(workspaceId, ownerUsername),
          username: ownerUsername,
          displayname: ownerDisplayname || null,
          email: ownerEmail || null,
          role: 'owner',
          created_at: now,
          updated_at: now,
        }];

        // 3. 顺带邀请的成员(按 username 去重,避免确定性 member_id 主键冲突)
        const seen = new Set([ownerUsername]);
        for (const m of members) {
          if (!m.username || seen.has(m.username)) continue;
          seen.add(m.username);
          const role = ALLOWED_ROLES.includes(m.role) ? m.role : DEFAULT_ROLE;
          memberRows.push({
            workspace_id: workspaceId,
            workspace_member_id: getTeamMemberId(workspaceId, m.username),
            username: m.username,
            displayname: m.displayname || null,
            email: m.email || null,
            role,
            created_at: now,
            updated_at: now,
          });
        }

        await trx('workspace_members').insert(memberRows);
        await require('../../utils/workspace-library.ts').initializeWorkspaceLibrary(
          trx, workspaceId, memberRows.find(member => member.role === 'owner'), now,
        );
        if (irdmsProjectId) {
          await trx('workspace_irdms_refs').insert({
            workspace_id: workspaceId,
            irdms_project_id: irdmsProjectId,
            description: irdmsDescription || null,
            created_at: now,
            updated_at: now,
          });
        }
        return memberRows.length;
      });

      if (result?.irdmsAlreadyLinked) {
        ctx.body = { code: -1, msg: 'FAIL', error: '该 IRDMS 项目已被您关联' };
        return;
      }

      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: {
          workspace_id: workspaceId,
          workspace_name: workspaceName,
          workspace_member_id: getTeamMemberId(workspaceId, ownerUsername),
          member_count: result,
          irdms_project_id: irdmsProjectId,
          workspace_kind: irdmsProjectId ? 'irdms' : 'normal',
        },
      };
    } catch (err) {
      ctx.logger.error('Team add error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 将现有项目更换到另一个 IRDMS 项目，同时同步名称、来源引用，并仅补充缺失成员。
  async changeIrdms() {
    const { ctx } = this;
    const {
      workspace_id: workspaceId,
      workspace_name: workspaceNameRaw,
      operator_member_id: operatorId,
      irdms_project_id: irdmsProjectIdRaw,
      irdms_project_num: irdmsProjectNumRaw,
      description,
      members,
    } = ctx.request.body;
    const workspaceName = typeof workspaceNameRaw === 'string'
      ? workspaceNameRaw.trim()
      : workspaceNameRaw;
    const irdmsProjectId = normalizeIrdmsProjectRef(irdmsProjectIdRaw)
      || normalizeIrdmsProjectRef(irdmsProjectNumRaw);
    const irdmsDescription = typeof description === 'string' ? description.trim() : '';

    if (!workspaceId || !workspaceName || !irdmsProjectId) {
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: '缺少必要参数 workspace_id、workspace_name 或 irdms_project_id',
      };
      return;
    }
    if (members != null && !Array.isArray(members)) {
      ctx.body = { code: -1, msg: 'FAIL', error: '参数 members 格式不正确' };
      return;
    }

    try {
      const check = await this._checkOperator(operatorId, workspaceId, ['owner', 'admin']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }

      const result = await this.getKnex().transaction(async trx => {
        const workspace = await trx('workspaces')
          .where({ workspace_id: workspaceId })
          .first('workspace_id', 'owner_username');
        if (!workspace) return { missingWorkspace: true };

        const currentRef = await trx('workspace_irdms_refs')
          .where({ workspace_id: workspaceId })
          .first('workspace_id');
        if (!currentRef) return { missingIrdmsRef: true };

        const associationUsername = normalizeUsername(ctx.state?.user?.username)
          || normalizeUsername(check.member?.username);
        const alreadyLinked = await hasIrdmsAssociationConflict(
          trx,
          associationUsername,
          irdmsProjectId,
          workspaceId,
        );
        if (alreadyLinked) return { irdmsAlreadyLinked: true };

        const now = new Date();
        await trx('workspaces')
          .where({ workspace_id: workspaceId })
          .update({
            workspace_name: workspaceName,
            updated_at: now,
          });
        await trx('workspace_irdms_refs')
          .where({ workspace_id: workspaceId })
          .update({
            irdms_project_id: irdmsProjectId,
            description: irdmsDescription || null,
            updated_at: now,
          });

        return mergeWorkspaceMembers(trx, workspaceId, members, now);
      });

      if (result?.missingWorkspace) {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队不存在' };
        return;
      }
      if (result?.missingIrdmsRef) {
        ctx.body = { code: -1, msg: 'FAIL', error: '该项目未关联 IRDMS 项目' };
        return;
      }
      if (result?.irdmsAlreadyLinked) {
        ctx.body = { code: -1, msg: 'FAIL', error: '该 IRDMS 项目已被您关联' };
        return;
      }
      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: {
          changed: true,
          member_count: result.memberCount,
          irdms_project_id: irdmsProjectId,
          workspace_kind: 'irdms',
        },
      };
    } catch (err) {
      ctx.logger.error('Team changeIrdms error:', err);
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: err.message,
      };
    }
  }

  // 将普通项目关联到 IRDMS 项目，仅补充缺失成员，并保留项目原描述作为回退值。
  async linkIrdms() {
    const { ctx } = this;
    const {
      workspace_id: workspaceId,
      workspace_name: workspaceNameRaw,
      operator_member_id: operatorId,
      irdms_project_id: irdmsProjectIdRaw,
      irdms_project_num: irdmsProjectNumRaw,
      description,
      members,
    } = ctx.request.body;
    const workspaceName = typeof workspaceNameRaw === 'string'
      ? workspaceNameRaw.trim()
      : workspaceNameRaw;
    const irdmsProjectId = normalizeIrdmsProjectRef(irdmsProjectIdRaw)
      || normalizeIrdmsProjectRef(irdmsProjectNumRaw);
    const irdmsDescription = typeof description === 'string' ? description.trim() : '';

    if (!workspaceId || !workspaceName || !irdmsProjectId) {
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: '缺少必要参数 workspace_id、workspace_name 或 irdms_project_id',
      };
      return;
    }
    if (members != null && !Array.isArray(members)) {
      ctx.body = { code: -1, msg: 'FAIL', error: '参数 members 格式不正确' };
      return;
    }

    try {
      const check = await this._checkOperator(operatorId, workspaceId, ['owner', 'admin']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }

      const result = await this.getKnex().transaction(async trx => {
        const workspace = await trx('workspaces')
          .where({ workspace_id: workspaceId })
          .first('workspace_id', 'owner_username', 'description');
        if (!workspace) return { missingWorkspace: true };

        const currentRef = await trx('workspace_irdms_refs')
          .where({ workspace_id: workspaceId })
          .first('workspace_id');
        if (currentRef) return { alreadyLinked: true };

        const associationUsername = normalizeUsername(ctx.state?.user?.username)
          || normalizeUsername(check.member?.username);
        const alreadyLinked = await hasIrdmsAssociationConflict(
          trx,
          associationUsername,
          irdmsProjectId,
          workspaceId,
        );
        if (alreadyLinked) return { irdmsAlreadyLinked: true };

        const now = new Date();
        await trx('workspaces')
          .where({ workspace_id: workspaceId })
          .update({
            workspace_name: workspaceName,
            updated_at: now,
          });
        await trx('workspace_irdms_refs').insert({
          workspace_id: workspaceId,
          irdms_project_id: irdmsProjectId,
          description: irdmsDescription || workspace.description || null,
          created_at: now,
          updated_at: now,
        });

        return mergeWorkspaceMembers(trx, workspaceId, members, now);
      });

      if (result?.missingWorkspace) {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队不存在' };
        return;
      }
      if (result?.alreadyLinked) {
        ctx.body = { code: -1, msg: 'FAIL', error: '该项目已关联 IRDMS 项目' };
        return;
      }
      if (result?.irdmsAlreadyLinked) {
        ctx.body = { code: -1, msg: 'FAIL', error: '该 IRDMS 项目已被您关联' };
        return;
      }
      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: {
          linked: true,
          member_count: result.memberCount,
          irdms_project_id: irdmsProjectId,
          workspace_kind: 'irdms',
        },
      };
    } catch (err) {
      ctx.logger.error('Team linkIrdms error:', err);
      ctx.body = {
        code: -1,
        msg: 'FAIL',
        error: err.message,
      };
    }
  }

  // 仅解除项目与 IRDMS 项目的引用，不删除项目内容、成员或评论。
  async unlinkIrdms() {
    const { ctx } = this;
    const {
      workspace_id: workspaceId,
      operator_member_id: operatorId,
    } = ctx.request.body;

    if (!workspaceId) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_id' };
      return;
    }

    try {
      const check = await this._checkOperator(operatorId, workspaceId, ['owner', 'admin']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }

      const result = await this.getKnex().transaction(async trx => {
        const workspace = await trx('workspaces')
          .where({ workspace_id: workspaceId })
          .first('workspace_id');
        if (!workspace) return { missingWorkspace: true };

        const now = new Date();
        const deleted = await trx('workspace_irdms_refs')
          .where({ workspace_id: workspaceId })
          .del();
        if (deleted === 0) return { missingIrdmsRef: true };

        await trx('workspaces')
          .where({ workspace_id: workspaceId })
          .update({ updated_at: now });
        return { unlinked: true };
      });

      if (result?.missingWorkspace) {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队不存在' };
        return;
      }
      if (result?.missingIrdmsRef) {
        ctx.body = { code: -1, msg: 'FAIL', error: '该项目未关联 IRDMS 项目' };
        return;
      }
      ctx.body = { code: 0, msg: 'SUCCESS', data: { unlinked: true } };
    } catch (err) {
      ctx.logger.error('Team unlinkIrdms error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 删除团队(连同成员一并清理)
  async del() {
    const { ctx } = this;
    const { workspace_id: workspaceId } = ctx.params;
    const { operator_member_id: operatorId } = ctx.query;

    if (!workspaceId) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_id' };
      return;
    }

    try {
      // 仅 owner 可删除团队
      const check = await this._checkOperator(operatorId, workspaceId, ['owner']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }
      const deleted = await this.getKnex().transaction(async trx => {
        const ws = await trx('workspaces').where({ workspace_id: workspaceId }).del('*');
        await trx('workspace_members').where({ workspace_id: workspaceId }).del();
        return ws.length;
      });

      if (deleted === 0) {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队不存在' };
        return;
      }
      ctx.body = { code: 0, msg: 'SUCCESS', data: { deleted: true } };
    } catch (err) {
      ctx.logger.error('Team delete error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 修改团队名称;普通项目可同时更新描述,IRDMS 描述仍保留在关联表
  async rename() {
    const { ctx } = this;
    const {
      workspace_id: workspaceId,
      workspace_name: workspaceNameRaw,
      operator_member_id: operatorId,
      description,
    } = ctx.request.body;
    const workspaceName = typeof workspaceNameRaw === 'string' ? workspaceNameRaw.trim() : workspaceNameRaw;

    if (!workspaceId || !workspaceName) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_id 或 workspace_name' };
      return;
    }

    try {
      // owner 或 admin 可修改项目信息
      const check = await this._checkOperator(operatorId, workspaceId, ['owner', 'admin']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }
      const result = await this.getKnex().transaction(async trx => {
        const workspace = await trx('workspaces')
          .where({ workspace_id: workspaceId })
          .first('workspace_id', 'owner_username');
        if (!workspace) return { count: 0 };

        const now = new Date();
        const irdmsRef = await trx('workspace_irdms_refs')
          .where({ workspace_id: workspaceId })
          .first();
        const patch = { workspace_name: workspaceName, updated_at: now };
        if (!irdmsRef) {
          const hasDescription = 'description' in ctx.request.body;
          if (hasDescription) {
            const normalizedDescription = typeof description === 'string' ? description.trim() : '';
            patch.description = normalizedDescription || null;
          }
        }
        const updated = await trx('workspaces')
          .where({ workspace_id: workspaceId })
          .update(patch, ['workspace_id']);
        return { count: updated.length };
      });

      if (result?.count === 0) {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队不存在' };
        return;
      }
      ctx.body = { code: 0, msg: 'SUCCESS', data: { renamed: true } };
    } catch (err) {
      ctx.logger.error('Team rename error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 邀请团队成员(批量)
  async invite() {
    const { ctx } = this;
    const { workspace_id: workspaceId, members = [], operator_member_id: operatorId } = ctx.request.body;

    if (!workspaceId) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_id' };
      return;
    }
    if (!Array.isArray(members) || members.length === 0) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 members' };
      return;
    }

    try {
      const k = this.getKnex();
      // 仅 owner 和 admin 可邀请成员。admin 可邀请 admin。
      const check = await this._checkOperator(operatorId, workspaceId, ['owner', 'admin']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }
      // 团队必须存在
      const ws = await k('workspaces').where({ workspace_id: workspaceId }).first();
      if (!ws) {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队不存在' };
        return;
      }

      // 已有成员(用于跳过重复邀请,避免确定性 member_id 主键冲突)
      const existing = await k('workspace_members')
        .where({ workspace_id: workspaceId })
        .select('username');
      const existingNames = new Set(existing.map(r => r.username));

      const now = new Date();
      const memberRows = [];
      const seen = new Set();
      for (const m of members) {
        if (!m.username || existingNames.has(m.username) || seen.has(m.username)) continue;
        seen.add(m.username);
        const role = ALLOWED_ROLES.includes(m.role) ? m.role : DEFAULT_ROLE;
        memberRows.push({
          workspace_id: workspaceId,
          workspace_member_id: getTeamMemberId(workspaceId, m.username),
          username: m.username,
          displayname: m.displayname || null,
          email: m.email || null,
          role,
          created_at: now,
          updated_at: now,
        });
      }

      if (memberRows.length === 0) {
        ctx.body = { code: -1, msg: 'FAIL', error: '没有需要新增的成员(均已是团队成员)' };
        return;
      }

      await k('workspace_members').insert(memberRows);

      // 邀请成功后给邀请人和被邀请人都发送 Hiklink 通知
      const inviterName = check.member.displayname || check.member.username;
      const invitedNames = memberRows.map(m => m.displayname || m.username).join('、');
      const teamName = ws.workspace_name;
      const notifyTargets = [
        { user: check.member.username, msg: `【HiDesign团队消息】📢 你邀请了 ${invitedNames} 加入了团队「${teamName}」🎉` },
        ...memberRows.map(m => ({
          user: m.username,
          msg: `【HiDesign团队消息】📢 ${inviterName} 邀请你加入了团队「${teamName}」🎉`,
        })),
      ];
      const notifyResults = await Promise.allSettled(
        notifyTargets.map(t => sendHiklinkMessage(t.msg, t.user))
      );
      for (const r of notifyResults) {
        if (r.status === 'rejected') {
          ctx.logger.warn('Hiklink notify failed:', r.reason && r.reason.message);
        }
      }
      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: { invited: memberRows.length, skipped: members.length - memberRows.length },
      };
    } catch (err) {
      ctx.logger.error('Team invite error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 查询当前用户创建或加入的团队列表
  async myTeams() {
    const { ctx } = this;
    const username = ctx.query.username;
    const normalizedUsername = normalizeUsername(username);

    if (!normalizedUsername) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 username' };
      return;
    }

    try {
      const k = this.getKnex();
      const teams = (await k('workspaces as w')
        .join('workspace_members as m', 'w.workspace_id', 'm.workspace_id')
        .leftJoin('workspace_irdms_refs as ir', 'ir.workspace_id', 'w.workspace_id')
        .select(
          'w.workspace_id',
          'w.workspace_name',
          'w.owner_username',
          'w.owner_displayname',
          'w.created_at',
          'm.workspace_member_id',
          'm.role',
          'm.created_at as joined_at',
          'ir.irdms_project_id'
        )
        .whereRaw('LOWER(m.username) = ?', [normalizedUsername])
        .whereNot('w.workspace_id', getSharedSpaceTeamId())
        .orderBy('w.created_at', 'asc'))
        .map(team => ({
          ...team,
          workspace_kind: team.irdms_project_id ? 'irdms' : 'normal',
        }));

      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: { teams },
      };
    } catch (err) {
      ctx.logger.error('Team myTeams error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 根据团队 ID 获取团队成员列表
  async members() {
    const { ctx } = this;
    const { workspace_id: workspaceId } = ctx.params;

    if (!workspaceId) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_id' };
      return;
    }

    try {
      const k = this.getKnex();
      const ws = await k('workspaces').where({ workspace_id: workspaceId }).first();
      if (!ws) {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队不存在' };
        return;
      }

      const list = await k('workspace_members as wm')
        .leftJoin('community_publisher_profiles as cpp', 'cpp.username', k.raw('LOWER(??)', [ 'wm.username' ]))
        .where({ 'wm.workspace_id': workspaceId })
        .select('wm.workspace_member_id', 'wm.username', 'wm.displayname', 'wm.email', 'wm.role', 'wm.created_at', 'cpp.avatar_digest')
        .orderBy('wm.created_at', 'asc');

      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: {
          workspace_id: ws.workspace_id,
          workspace_name: ws.workspace_name,
          owner_username: ws.owner_username,
          members: list.map(({ avatar_digest, ...member }) => ({
            ...member,
            avatar_url: avatar_digest ? '/api/hdw/api/community/avatar/' + avatar_digest : null,
          })),
        },
      };
    } catch (err) {
      ctx.logger.error('Team members error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 添加项目成员时只读已缓存的头像，不触发 OA 资料同步。
  async memberAvatars() {
    const { ctx } = this;
    const usernames = ctx.request.body?.usernames;
    if (!Array.isArray(usernames) || !usernames.length || usernames.length > 30) {
      ctx.status = 400;
      ctx.body = { code: -1, error: 'INVALID_USERNAMES' };
      return;
    }
    const accounts = usernames.map(normalizeUsername).filter(name => /^[a-z0-9._-]{2,100}$/.test(name));
    const k = this.getKnex();
    const profiles = await k('community_publisher_profiles')
      .whereIn('username', accounts)
      .select('username', 'avatar_digest');
    const avatars = Object.fromEntries(profiles.map(row => [ row.username, row.avatar_digest ]));
    ctx.body = { code: 0, data: { avatars } };
  }

  // 检查用户是否已是团队成员
  async checkMember() {
    const { ctx } = this;
    const { workspace_id: workspaceId } = ctx.params;
    const { username } = ctx.query;

    if (!workspaceId || !username) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_id 或 username' };
      return;
    }

    try {
      const k = this.getKnex();
      const member = await k('workspace_members')
        .where({ workspace_id: workspaceId, username })
        .first();
      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: {
          is_member: Boolean(member),
          role: member ? member.role : null,
        },
      };
    } catch (err) {
      ctx.logger.error('Team checkMember error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 根据 workspace_member_id 查询单个成员信息
  async memberDetail() {
    const { ctx } = this;
    const { workspace_id: workspaceId, workspace_member_id: memberId } = ctx.params;

    if (!workspaceId || !memberId) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_id 或 workspace_member_id' };
      return;
    }

    try {
      const k = this.getKnex();
      const member = await k('workspace_members')
        .where({ workspace_member_id: memberId, workspace_id: workspaceId })
        .first();
      if (!member) {
        ctx.body = { code: -1, msg: 'FAIL', error: '成员不存在' };
        return;
      }
      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: {
          workspace_member_id: member.workspace_member_id,
          workspace_id: member.workspace_id,
          username: member.username,
          displayname: member.displayname,
          email: member.email,
          role: member.role,
          created_at: member.created_at,
        },
      };
    } catch (err) {
      ctx.logger.error('Team memberDetail error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 查询单个团队详情(不含成员)
  async detail() {
    const { ctx } = this;
    const { workspace_id: workspaceId } = ctx.params;

    if (!workspaceId) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_id' };
      return;
    }

    try {
      const k = this.getKnex();
      const ws = await k('workspaces').where({ workspace_id: workspaceId }).first();
      if (!ws) {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队不存在' };
        return;
      }
      const irdmsRef = await k('workspace_irdms_refs')
        .where({ workspace_id: workspaceId })
        .first();
      ctx.body = {
        code: 0,
        msg: 'SUCCESS',
        data: {
          ...ws,
          description: irdmsRef ? irdmsRef.description : ws.description,
          irdms_project_id: irdmsRef?.irdms_project_id ?? null,
        },
      };
    } catch (err) {
      ctx.logger.error('Team detail error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 移除团队成员(owner 不可被移除)
  async removeMember() {
    const { ctx } = this;
    const { workspace_member_id: memberIds, operator_member_id: operatorId } = ctx.request.body;

    if (!memberIds) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_member_id' };
      return;
    }

    try {
      const k = this.getKnex();
      // 支持单个 ID 或 ID 数组
      const ids = Array.isArray(memberIds) ? memberIds : [memberIds];
      if (ids.length === 0) {
        ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_member_id' };
        return;
      }
      // 不能移除自己,请走 quit 接口
      if (operatorId && ids.includes(operatorId)) {
        ctx.body = { code: -1, msg: 'FAIL', error: '不能移除自己,请使用退出团队接口' };
        return;
      }

      const members = await k('workspace_members')
        .whereIn('workspace_member_id', ids)
        .select('workspace_member_id', 'username', 'displayname', 'role', 'workspace_id');
      if (members.length === 0) {
        ctx.body = { code: -1, msg: 'FAIL', error: '成员不存在' };
        return;
      }
      const workspaceId = members[0].workspace_id;
      if (members.some(member => member.workspace_id !== workspaceId)) {
        ctx.status = 400;
        ctx.body = { code: -1, msg: 'FAIL', error: '不能跨团队批量移除成员' };
        return;
      }

      // owner 或 admin 可移除成员
      const check = await this._checkOperator(operatorId, workspaceId, ['owner', 'admin']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }

      const owners = members.filter(m => m.role === 'owner');
      if (owners.length > 0) {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队所有者不可移除,请先转让团队' };
        return;
      }
      // admin 只能移除 member/guest 级别成员,不能移除其他 admin
      if (check.member.role === 'admin') {
        const admins = members.filter(m => m.role === 'admin');
        if (admins.length > 0) {
          ctx.body = { code: -1, msg: 'FAIL', error: '管理员不可移除其他管理员,仅所有者可以' };
          return;
        }
      }

      const deleted = await k('workspace_members')
        .whereIn('workspace_member_id', ids)
        .del();

      // 移除成功后给操作人和被移除人都发送 Hiklink 通知
      const wsInfo = await k('workspaces').where({ workspace_id: workspaceId }).first();
      const teamName = wsInfo ? wsInfo.workspace_name : workspaceId;
      const operatorName = check.member.displayname || check.member.username;
      const removedNames = members.map(m => m.displayname || m.username).join('、');
      const notifyTargets = [
        { user: check.member.username, msg: `【HiDesign团队消息】📢 你将 ${removedNames} 移出了团队「${teamName}」` },
        ...members.map(m => ({
          user: m.username,
          msg: `【HiDesign团队消息】📢 ${operatorName} 将你移出了团队「${teamName}」`,
        })),
      ];
      const notifyResults = await Promise.allSettled(
        notifyTargets.map(t => sendHiklinkMessage(t.msg, t.user))
      );
      for (const r of notifyResults) {
        if (r.status === 'rejected') {
          ctx.logger.warn('Hiklink notify failed:', r.reason && r.reason.message);
        }
      }
      ctx.body = { code: 0, msg: 'SUCCESS', data: { removed: deleted } };
    } catch (err) {
      ctx.logger.error('Team removeMember error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 修改成员角色(owner 角色不可直接改,需走转让)
  async updateRole() {
    const { ctx } = this;
    const { workspace_member_id: memberId, role, operator_member_id: operatorId } = ctx.request.body;

    if (!memberId || !role) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_member_id 或 role' };
      return;
    }
    if (!ALLOWED_ROLES.includes(role)) {
      ctx.body = { code: -1, msg: 'FAIL', error: `role 只允许 ${ALLOWED_ROLES.join('/')} ` };
      return;
    }

    try {
      const k = this.getKnex();
      const member = await k('workspace_members')
        .where({ workspace_member_id: memberId })
        .first();
      if (!member) {
        ctx.body = { code: -1, msg: 'FAIL', error: '该成员不在团队中' };
        return;
      }
      if (member.role === 'owner') {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队所有者角色不可直接修改,请使用转让' };
        return;
      }

      // owner 或 admin 可修改角色
      const check = await this._checkOperator(operatorId, member.workspace_id, ['owner', 'admin']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }
      // admin 只能修改 member/guest 级别成员的角色,不能改其他 admin
      if (check.member.role === 'admin' && member.role === 'admin') {
        ctx.body = { code: -1, msg: 'FAIL', error: '管理员不可修改其他管理员的角色,仅所有者可以' };
        return;
      }

      await k('workspace_members')
        .where({ workspace_member_id: memberId })
        .update({ role, updated_at: new Date() });

      // 角色变更后给操作人和被操作人都发送 Hiklink 通知
      const wsInfo = await k('workspaces').where({ workspace_id: member.workspace_id }).first();
      const teamName = wsInfo ? wsInfo.workspace_name : member.workspace_id;
      const operatorName = check.member.displayname || check.member.username;
      const targetName = member.displayname || member.username;
      const roleLabel = { admin: '管理员', member: '成员', guest: '访客' }[role] || role;
      const notifyTargets = [
        { user: check.member.username, msg: `【HiDesign团队消息】📢 你将 ${targetName} 的角色修改为「${roleLabel}」` },
        { user: member.username, msg: `【HiDesign团队消息】📢 ${operatorName} 将你的角色修改为「${roleLabel}」` },
      ];
      const notifyResults = await Promise.allSettled(
        notifyTargets.map(t => sendHiklinkMessage(t.msg, t.user))
      );
      for (const r of notifyResults) {
        if (r.status === 'rejected') {
          ctx.logger.warn('Hiklink notify failed:', r.reason && r.reason.message);
        }
      }
      ctx.body = { code: 0, msg: 'SUCCESS', data: { updated: true } };
    } catch (err) {
      ctx.logger.error('Team updateRole error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 退出团队(owner 不可退出,需先转让)
  async quit() {
    const { ctx } = this;
    const { workspace_member_id: memberId } = ctx.request.body;

    if (!memberId) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_member_id' };
      return;
    }

    try {
      const k = this.getKnex();
      const member = await k('workspace_members')
        .where({ workspace_member_id: memberId })
        .first();
      if (!member) {
        ctx.body = { code: -1, msg: 'FAIL', error: '该成员不在团队中' };
        return;
      }
      if (member.role === 'owner') {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队所有者不可退出,请先转让团队' };
        return;
      }

      await k('workspace_members')
        .where({ workspace_member_id: memberId })
        .del();
      ctx.body = { code: 0, msg: 'SUCCESS', data: { quited: true } };
    } catch (err) {
      ctx.logger.error('Team quit error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }

  // 转让团队所有权(原 owner 降为 admin,新 owner 升为 owner)
  async transfer() {
    const { ctx } = this;
    const { workspace_member_id: memberId, operator_member_id: operatorId } = ctx.request.body;

    if (!memberId) {
      ctx.body = { code: -1, msg: 'FAIL', error: '缺少必要参数 workspace_member_id' };
      return;
    }

    try {
      const k = this.getKnex();
      // 新 owner 必须已是团队成员
      const newOwner = await k('workspace_members')
        .where({ workspace_member_id: memberId })
        .first();
      if (!newOwner) {
        ctx.body = { code: -1, msg: 'FAIL', error: '新所有者不在团队成员中,请先邀请加入' };
        return;
      }
      const workspaceId = newOwner.workspace_id;
      const ws = await k('workspaces').where({ workspace_id: workspaceId }).first();
      if (!ws) {
        ctx.body = { code: -1, msg: 'FAIL', error: '团队不存在' };
        return;
      }
      if (newOwner.username === ws.owner_username) {
        ctx.body = { code: -1, msg: 'FAIL', error: '新所有者与当前所有者相同' };
        return;
      }

      // 仅 owner 可转让团队
      const check = await this._checkOperator(operatorId, workspaceId, ['owner']);
      if (check.error) {
        ctx.body = { code: -1, msg: 'FAIL', error: check.error };
        return;
      }

      const now = new Date();
      await k.transaction(async trx => {
        // 更新团队主表的 owner
        await trx('workspaces')
          .where({ workspace_id: workspaceId })
          .update({
            owner_username: newOwner.username,
            owner_displayname: newOwner.displayname || null,
            updated_at: now,
          });
        // 原 owner 降为 admin
        await trx('workspace_members')
          .where({ workspace_id: workspaceId, username: ws.owner_username })
          .update({ role: 'admin', updated_at: now });
        // 新 owner 升为 owner
        await trx('workspace_members')
          .where({ workspace_member_id: memberId })
          .update({ role: 'owner', updated_at: now });
      });

      ctx.body = { code: 0, msg: 'SUCCESS', data: { transfered: true } };
    } catch (err) {
      ctx.logger.error('Team transfer error:', err);
      ctx.body = { code: -1, msg: 'FAIL', error: err.message };
    }
  }
}

module.exports = TeamController;
