import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ActionMenu, Button } from '@open-design/components';
import { ArrowDown, ArrowUp, Check, ChevronDown, CircleAlert, Plus, Search, UserMinus, Users } from 'lucide-react';
import { Icon } from './Icon';
import type { CollabMemberRole as MemberRole, WorkspaceCollabContext } from '@open-design/contracts';
import { useT } from '../i18n';
import type { Dict } from '../i18n/types';
import { currentUserDirectoryEntry, useTeamMembers } from '../collab/useTeamMembers';
import { avatarColorForDisplayName } from '../utils/avatarColor';
import { userFacingError } from '../utils/userFacingError';
import { notifyToast } from './toast-context';
import { useThumbnailVisibility } from './design-files/useThumbnailVisibility';
import { memberDepartment, searchMemberDirectory } from './member-directory';
import { Modal } from './Modal';
import styles from './ProjectMembersTable.module.css';

interface TeamMember {
  workspaceMemberId: string;
  displayName: string;
  email: string;
  account: string;
  role: MemberRole;
  joinedAt: string;
  avatarUrl?: string | null;
}

const ROLE_KEY: Record<MemberRole, keyof Dict> = {
  owner: 'teamSpace.roleOwner',
  admin: 'teamSpace.roleAdmin',
  member: 'teamSpace.roleMember',
  guest: 'teamSpace.roleGuest',
};

function formatJoinedDate(dateStr: string): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

type DepartmentLookups = Map<string, Promise<string | undefined>>;

function MemberInfo({ member, me, lookups }: {
  member: TeamMember;
  me: boolean;
  lookups: DepartmentLookups;
}) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const visible = useThumbnailVisibility(ref, '0px');
  const { account, displayName } = member;
  const [path, setPath] = useState<string>();

  useEffect(() => {
    if (!visible || !account) return;
    let active = true;
    let pending = lookups.get(account);
    if (!pending) {
      // HDW only returns the roster. Never infer a department from a name alone.
      pending = searchMemberDirectory(displayName, AbortSignal.timeout(5000))
        .then(people => people.find(person => {
          const email = person.email?.trim().toLowerCase();
          return account.includes('@') ? email === account : email?.split('@')[0] === account;
        })?.userDeptPath)
        .catch(() => {
          lookups.delete(account);
          return undefined;
        });
      lookups.set(account, pending);
    }
    void pending.then(value => { if (active) setPath(value); });
    return () => { active = false; };
  }, [visible, account, displayName, lookups]);

  const department = memberDepartment(path);
  return (
    <div className={styles.memberInfo} ref={ref}>
      <span className={styles.memberName}>
        <span className="od-tooltip" data-tooltip-overflow-only="" data-tooltip={displayName}>{displayName}</span>
        {me && <span className={styles.me}>{t('teamSpace.me')}</span>}
      </span>
      {department.short && (
        <span className={`${styles.memberDepartment} od-tooltip`} data-tooltip={department.full} data-tooltip-placement="bottom"
          data-tooltip-overflow-only={department.full === department.short ? '' : undefined}>
          {department.short}
        </span>
      )}
    </div>
  );
}

type RoleFilter = MemberRole | 'all';

function RoleFilterButton({ value, candidates, onChange }: {
  value: RoleFilter;
  candidates: TeamMember[];
  onChange: (role: RoleFilter) => void;
}) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const label = (role: RoleFilter) => role === 'all' ? t('teamSpace.allRoles') : t(ROLE_KEY[role]);
  const filtered = value !== 'all';

  useLayoutEffect(() => {
    const panel = menu.current;
    const button = trigger.current;
    if (!open || !panel || !button) return;
    const rect = button.getBoundingClientRect();
    panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - panel.offsetWidth - 8)) + 'px';
    panel.style.top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - panel.offsetHeight - 8)) + 'px';
    panel.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    function close(event: Event) {
      if (event.target instanceof Node && (panel?.contains(event.target) || button?.contains(event.target))) return;
      setOpen(false);
    }
    document.addEventListener('pointerdown', close, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  function dismiss() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  return (
    <>
      <button ref={trigger} type="button" className={styles.filter} data-filtered={filtered || undefined}
        aria-label={t('teamSpace.roleFilter', { role: label(value) })} aria-haspopup="menu"
        aria-expanded={open} onClick={() => setOpen(!open)}>
        <span><span className={filtered ? styles.prefix : undefined}>{t('teamSpace.colRole')}{filtered && ' · '}</span>{filtered && label(value)}</span>
        <Icon name="sliders" size={14} aria-hidden />
      </button>
      {open && createPortal(
        <div ref={menu} role="menu" aria-label={t('teamSpace.colRole')}
          className={`recent-projects__filter-menu ${styles.filterMenu}`} onKeyDown={event => {
            if (event.key === 'Escape' || event.key === 'Tab') { dismiss(); return; }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const items = Array.from(event.currentTarget.querySelectorAll('button'));
            const index = items.findIndex(item => item === document.activeElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
              : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
          }}>
          {(['all', 'owner', 'admin', 'member', 'guest'] as const).map(role => (
            <button key={role} type="button" role="menuitemradio" aria-checked={role === value}
              className={role === value ? 'is-active' : undefined} onClick={() => { onChange(role); dismiss(); }}>
              {label(role)} ({role === 'all' ? candidates.length : candidates.filter(m => m.role === role).length})
            </button>
          ))}
        </div>, document.body)}
    </>
  );
}

function RolePicker({ member, onChange }: { member: TeamMember; onChange: (role: MemberRole) => void }) {
  const t = useT();
  const anchor = useRef<HTMLButtonElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const label = t(ROLE_KEY[member.role]);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => selected.current?.focus({ preventScroll: true }));
    const scroller = anchor.current?.closest('[data-entry-scroll-content]');
    const close = () => setOpen(false);
    scroller?.addEventListener('scroll', close);
    return () => {
      cancelAnimationFrame(frame);
      scroller?.removeEventListener('scroll', close);
    };
  }, [open]);
  return (
    <>
      <button type="button" className={styles.role} data-role={member.role} ref={anchor}
        aria-label={t('workspaceInvite.roleFor', { name: member.displayName, role: label })}
        aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        {label}<ChevronDown size={12} aria-hidden />
      </button>
      {open && createPortal(
        <ActionMenu label={t('teamSpace.colRole')} className={styles.roleMenu} open anchorRef={anchor}
          onClose={() => setOpen(false)} submenuId={null} onSubmenuChange={() => {}}
          groups={[(['admin', 'member', 'guest'] as const).map(role => ({
            id: role, label: t(ROLE_KEY[role]),
            content: (
              <button type="button" role="menuitem" aria-current={role === member.role}
                ref={role === member.role ? selected : undefined}
                onKeyDown={event => {
                  if (event.key === 'Tab') {
                    setOpen(false);
                    anchor.current?.focus({ preventScroll: true });
                  }
                }}
                onClick={() => { anchor.current?.focus({ preventScroll: true }); onChange(role); }}>
                <span>{t(ROLE_KEY[role])}<small>{t(`workspaceInvite.${role}`)}</small></span>
                {role === member.role && <Check size={16} aria-hidden />}
              </button>
            ),
          }))]} />, document.body)}
    </>
  );
}

export function ProjectMembersTable({
  controlsTarget,
  onReadyChange,
  teamId,
  operator,
  workspaceContext,
}: {
  controlsTarget: HTMLDivElement | null;
  onReadyChange: (ready: boolean) => void;
  teamId?: string;
  operator: { memberId: string; role: MemberRole } | null;
  workspaceContext: WorkspaceCollabContext | null;
}) {
  const t = useT();
  const { resolve: resolveMember } = useTeamMembers(
    currentUserDirectoryEntry(workspaceContext),
    workspaceContext,
  );
  const [lookups] = useState<DepartmentLookups>(() => new Map());
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  const [revision, setRevision] = useState(0);
  const [removeTarget, setRemoveTarget] = useState<TeamMember | null>(null);

  const operatorMemberId = operator?.memberId ?? null;
  const operatorRole = operator?.role ?? null;
  const [order, setOrder] = useState<'none' | 'ascending' | 'descending'>('none');
  const SortIcon = order === 'ascending' ? ArrowUp : ArrowDown;
  const rank = (m: TeamMember) => m.role === 'owner' ? 0 : m.workspaceMemberId === operatorMemberId ? 1 : 2;
  const search = useRef<HTMLInputElement>(null);
  const table = useRef<HTMLTableElement>(null);
  const [filter, setFilter] = useState<RoleFilter>('all');
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const candidates = members.filter(m => m.displayName.toLowerCase().includes(term) || m.email.toLowerCase().includes(term));
  const results = candidates.filter(m => filter === 'all' || filter === m.role).sort((a, b) => {
    const priority = rank(a) - rank(b);
    if (priority || order === 'none') return priority;
    const delta = Date.parse(a.joinedAt) - Date.parse(b.joinedAt);
    return order === 'ascending' ? delta : -delta;
  });

  useLayoutEffect(() => {
    const scroller = table.current?.closest('[data-entry-scroll-content]');
    if (scroller) scroller.scrollTop = 0;
  }, [filter, term, order]);

  function reload() {
    setRevision(value => value + 1);
  }

  useEffect(() => {
    function onMembersUpdated(event: Event) {
      if ((event as CustomEvent).detail?.teamId === teamId) reload();
    }
    window.addEventListener('hdw:members-updated', onMembersUpdated);
    return () => window.removeEventListener('hdw:members-updated', onMembersUpdated);
  }, [teamId]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setStatus('loading');
    onReadyChange(false);
    async function load() {
      if (!teamId) throw new Error();
      const res = await fetch(`/api/hdw/api/team/${encodeURIComponent(teamId)}/members`, { cache: 'no-store', signal });
      const body = await res.json();
      if (signal.aborted) return;
      if (!res.ok || body?.code !== 0 || !Array.isArray(body.data?.members)) throw new Error();
      setMembers(body.data.members.map((m: {
        workspace_member_id: string; displayname: string; email: string; role: MemberRole;
        created_at: string; avatar_url?: string | null; username?: string;
      }) => ({
        workspaceMemberId: m.workspace_member_id,
        displayName: (m.displayname || m.username || m.email || '').split('@')[0] || '—',
        account: (m.email?.trim() || m.username?.trim() || '').toLowerCase(),
        email: m.email || '',
        role: m.role,
        joinedAt: m.created_at || '',
        avatarUrl: m.avatar_url?.trim() || null,
      })));
      setStatus('ready');
      onReadyChange(true);
    }
    void load().catch(() => { if (!signal.aborted) setStatus('error'); });
    return () => controller.abort();
  }, [teamId, revision, onReadyChange]);

  // Permission logic mirrors HDW updateRole: owner/admin can change roles,
  // but owner role is never editable (needs transfer), and admin can only
  // change member-level roles (not other admins).
  function canEdit(member: TeamMember): boolean {
    if (!operatorRole || !operatorMemberId) return false;
    if (member.role === 'owner') return false;
    if (member.workspaceMemberId === operatorMemberId) return false;
    if (operatorRole === 'owner') return member.role === 'admin' || member.role === 'member' || member.role === 'guest';
    if (operatorRole === 'admin') return member.role === 'member' || member.role === 'guest';
    return false;
  }

  async function confirmRemove() {
    const member = removeTarget;
    if (!member || !operatorMemberId || !canEdit(member)) return;
    setRemoveTarget(null);
    // Optimistic removal.
    setMembers((prev) => prev.filter((m) => m.workspaceMemberId !== member.workspaceMemberId));

    try {
      const res = await fetch('/api/hdw/api/team/member/remove', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_member_id: member.workspaceMemberId,
          operator_member_id: operatorMemberId,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        // Re-add on failure.
        setMembers((prev) => [...prev, member].sort((a, b) => a.displayName.localeCompare(b.displayName)));
        notifyToast({ message: userFacingError(body?.error ?? body?.msg, t, 'feedback.deleteFailed'), tone: 'error' });
      } else {
        notifyToast({ message: t('feedback.memberRemoved'), tone: 'success' });
      }
    } catch (err: any) {
      setMembers((prev) => [...prev, member].sort((a, b) => a.displayName.localeCompare(b.displayName)));
      notifyToast({ message: userFacingError(err, t, 'feedback.deleteFailed'), tone: 'error' });
    }
  }

  async function handleRoleChange(member: TeamMember, newRole: MemberRole) {
    if (!operatorMemberId || newRole === member.role) return;
    const prevRole = member.role;
    // Optimistic update.
    setMembers((prev) => prev.map((m) =>
      m.workspaceMemberId === member.workspaceMemberId ? { ...m, role: newRole } : m,
    ));

    try {
      const res = await fetch('/api/hdw/api/team/member/role', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_member_id: member.workspaceMemberId,
          role: newRole,
          operator_member_id: operatorMemberId,
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.code !== 0) {
        // Revert on failure.
        setMembers((prev) => prev.map((m) =>
          m.workspaceMemberId === member.workspaceMemberId ? { ...m, role: prevRole } : m,
        ));
        notifyToast({ message: userFacingError(body?.error ?? body?.msg, t, 'feedback.saveFailed'), tone: 'error' });
      } else {
        notifyToast({ message: t('feedback.roleUpdated'), tone: 'success' });
      }
    } catch (err: any) {
      setMembers((prev) => prev.map((m) =>
        m.workspaceMemberId === member.workspaceMemberId ? { ...m, role: prevRole } : m,
      ));
      notifyToast({ message: userFacingError(err, t, 'feedback.saveFailed'), tone: 'error' });
    }
  }

  function clearSearch() {
    setQuery('');
    search.current?.focus();
  }

  if (status === 'loading') {
    return (
      <div className={styles.loading} role="status" aria-label={t('teamSpace.membersLoading')}>
        <div />
        {Array.from({ length: 5 }, (_, index) => (
          <div key={index} className={styles.skeleton}><i /><span /><span /><span /></div>
        ))}
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className={styles.empty} role="alert">
        <span className={styles.drawing}><CircleAlert size={29} /></span>
        <strong>{t('teamSpace.membersFailed')}</strong>
        <span>{t('teamSpace.membersFailedHint')}</span>
        <Button onClick={reload}>{t('teamSpace.reloadMembers')}</Button>
      </div>
    );
  }

  const canManage = operatorRole === 'owner' || operatorRole === 'admin';
  const onlyMe = members.length === 1 && members[0]?.workspaceMemberId === operatorMemberId;
  const empty = (
    <div className={styles.empty} role="status">
      <span className={styles.drawing}><Users size={29} />{canManage && <b><Plus size={16} /></b>}</span>
      <strong>{t(onlyMe ? 'teamSpace.onlyMember' : 'teamSpace.noMembers')}</strong>
      {canManage && <span>{t('teamSpace.addMembersHint')}</span>}
    </div>
  );
  if (!members.length) return empty;

  const controls = (
    <div className={`recent-projects__search ${styles.search}`}>
      <Icon name="search" size={14} aria-hidden />
      <input ref={search} type="text" role="searchbox" aria-label={t('teamSpace.searchMembers')} placeholder={t('teamSpace.searchMembers')}
        value={query} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') clearSearch(); }} />
      {query && <button type="button" className="recent-projects__search-clear" aria-label={t('workspaceOverview.clearSearch')} onClick={clearSearch}>
        <Icon name="close" size={12} aria-hidden />
      </button>}
    </div>
  );

  return (
    <div className={styles.membersWrap}>
      {controlsTarget && createPortal(controls, controlsTarget)}
      <table ref={table} className={styles.table}>
        <thead>
          <tr>
            <th>{t('teamSpace.colMember')} <span>（{results.length}）</span></th>
            <th aria-sort={order}>
              <button type="button" onClick={() => setOrder(order === 'none' ? 'descending' : order === 'descending' ? 'ascending' : 'none')}>
                {t('teamSpace.colJoined')}{order === 'none' ? <Icon name="arrow-down-up" size={14} aria-hidden /> : <SortIcon size={14} aria-hidden />}
              </button>
            </th>
            <th><RoleFilterButton value={filter} candidates={candidates} onChange={setFilter} /></th>
            {canManage && <th>{t('teamSpace.colActions')}</th>}
          </tr>
        </thead>
        <tbody>
          {results.map((m) => {
            const initial = m.displayName.charAt(0).toUpperCase();
            const avatarUrl = m.avatarUrl
              ?? resolveMember(m.workspaceMemberId)?.avatarUrl
              ?? null;
            const editable = canEdit(m);
            return (
              <tr key={m.workspaceMemberId}>
                <td>
                  <div className={styles.memberCell}>
                    <span
                      className={styles.avatar}
                      style={{ '--avatar-tone': avatarColorForDisplayName(m.displayName) } as React.CSSProperties}
                      aria-hidden
                    >
                      {initial}
                      {avatarUrl ? (
                        <img
                          src={avatarUrl}
                          alt=""
                          onError={(event) => {
                            event.currentTarget.hidden = true;
                          }}
                          onLoad={(event) => {
                            event.currentTarget.hidden = false;
                          }}
                        />
                      ) : null}
                    </span>
                    <MemberInfo member={m} me={m.workspaceMemberId === operatorMemberId} lookups={lookups} />
                  </div>
                </td>
                <td className={styles.lastActiveCell}>
                  {formatJoinedDate(m.joinedAt)}
                </td>
                <td>
                  {editable ? (
                    <RolePicker member={m} onChange={role => void handleRoleChange(m, role)} />
                  ) : (
                    <span className={styles.role} data-role={m.role}>
                      {t(ROLE_KEY[m.role])}
                    </span>
                  )}
                </td>
                {canManage ? (
                  <td className={styles.actionsCell}>
                    {editable && (
                      <Button variant="ghost" size="icon" className={`${styles.removeBtn} od-tooltip`}
                        data-tooltip={t('teamSpace.removeMember')} data-tooltip-placement="bottom"
                        aria-label={t('workspaceInvite.remove', { name: m.displayName })}
                        onClick={() => setRemoveTarget(m)}>
                        <UserMinus size={17} aria-hidden />
                      </Button>
                    )}
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
      {!results.length && (
        <div className={styles.empty} role="status">
          <span className={styles.drawing}><Search size={29} /></span>
          <strong>{t('teamSpace.noMemberMatches')}</strong>
          <span>{t('teamSpace.noMemberMatchesHint')}</span>
          <Button onClick={() => { setFilter('all'); clearSearch(); }}>{t('teamSpace.resetMemberFilters')}</Button>
        </div>
      )}
      {onlyMe && !term && filter === 'all' && empty}
      {removeTarget ? (
        <Modal
          alert
          title={t('teamSpace.removeConfirmTitle', { name: removeTarget.displayName })}
          description={t('teamSpace.removeConfirmMsg')}
          cancelLabel={t('common.cancel')}
          confirmLabel={t('teamSpace.removeConfirmBtn')}
          onCancel={() => setRemoveTarget(null)}
          onConfirm={confirmRemove}
        />
      ) : null}
    </div>
  );
}
