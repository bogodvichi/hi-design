import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogBody, DialogFooter, DialogHeader, DialogTitle, DialogToolbar } from '@open-design/components';
import type { HdwMemberAvatarsRequest, HdwMemberAvatarsResponse, WorkspaceCollabContext } from '@open-design/contracts';
import { ArrowLeft, Check, ChevronDown, CircleCheck, ContactRound, Info, Plus, Search, X } from 'lucide-react';
import { getStoredUsername } from '../auth/auth';
import { getTeamMemberId } from '../utils/deterministicId';
import { userFacingError } from '../utils/userFacingError';
import type { Person } from './PersonPicker';
import { useT } from '../i18n';
import styles from './InviteDialog.module.css';

const roles = ['admin', 'member', 'guest'] as const;
type Role = typeof roles[number];
type Selection = { person: Person; role: Role };

interface Props {
  open: boolean;
  onClose: () => void;
  workspaceContext: WorkspaceCollabContext | null;
  teamId?: string;
  canAssignRoles?: boolean;
  onSubmit?: () => void;
}

export function InviteDialog({ open, ...props }: Props) {
  if (!open) return null;
  return <MemberDialog key={props.teamId || props.workspaceContext?.workspaceId} {...props} />;
}

function username(person: Person) {
  return person.email?.split('@')[0]?.trim() ?? '';
}

async function loadMembers(workspaceId: string, signal: AbortSignal) {
  const response = await fetch(`/api/hdw/api/team/${encodeURIComponent(workspaceId)}/members`, { cache: 'no-store', signal });
  const body = await response.json();
  if (!response.ok || body?.code !== 0 || !Array.isArray(body.data?.members)) throw new Error();
  return new Set<string>(body.data.members.map((member: { username: string }) => member.username.toLowerCase()));
}

function directoryImage(person: Person) {
  return typeof person.img === 'string' ? person.img.trim() : '';
}

async function cachedAvatars(workspaceId: string, usernames: string[]): Promise<Record<string, string>> {
  const response = await fetch(`/api/hdw/api/team/${encodeURIComponent(workspaceId)}/member-avatars`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ usernames } satisfies HdwMemberAvatarsRequest),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error();
  const body: HdwMemberAvatarsResponse = await response.json();
  return body.data?.avatars ?? {};
}

function PersonLabel({ person, avatars, lookup }: {
  person: Person;
  avatars: Map<string, string>;
  lookup: (accounts: string[]) => void;
}) {
  const id = String(person.id);
  const account = username(person).toLowerCase();
  const [failedImage, setFailedImage] = useState<string>();
  const direct = directoryImage(person);
  const image = direct && !failedImage ? direct : account ? avatars.get(account) : '';
  const department = person.userDeptPath?.split('\\').filter(Boolean).slice(-2).join(' / ');
  return (
    <>
      <span className={styles.avatar} aria-hidden="true" data-color={id.charCodeAt(id.length - 1) % 5}>
        {image === undefined ? null : image && image !== failedImage
          ? <img src={image} alt="" onError={() => {
            setFailedImage(image);
            if (image === direct) lookup([account]);
          }} />
          : person.name[0]}
      </span>
      <span className={styles.person}>
        <span title={person.name}>{person.name}</span>
        {department && <small title={person.userDeptPath}>{department}</small>}
      </span>
    </>
  );
}

function MemberDialog({ onClose, onSubmit, teamId, workspaceContext, canAssignRoles = true }: Omit<Props, 'open'>) {
  const t = useT();
  const workspaceId = teamId || workspaceContext?.workspaceId;
  const [selected, setSelected] = useState<Selection[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [added, setAdded] = useState<number | null>(null);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<Selection | 'help' | null>(null);
  const count = selected.length;
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Person[] | 'error' | null>(null);
  const [retry, setRetry] = useState(0);
  const members = useRef<Set<string> | null>(null);
  const [avatars, setAvatars] = useState(() => new Map<string, string>());
  const requestedAvatars = useRef(new Set<string>());
  const searching = !!query.trim();
  const input = useRef<HTMLInputElement>(null);

  // Decide direction against the dialog edge, not the viewport. A short list may need
  // the menu to extend above the dialog so it doesn't cover its own trigger.
  useLayoutEffect(() => {
    const trigger = anchor.current;
    const panel = popup.current;
    const dialog = panel?.parentElement;
    if (!menu || !trigger || !panel || !dialog) return;
    const place = () => {
      const button = trigger.getBoundingClientRect();
      const bounds = dialog.getBoundingClientRect();
      const below = button.bottom - bounds.top + 4;
      const above = button.top - bounds.top - panel.offsetHeight - 6;
      const fitsBelow = below + panel.offsetHeight < bounds.height - 8;
      panel.style.top = Math.max(8 - bounds.top, fitsBelow ? below : above) + 'px';
      panel.style.left = Math.max(10, button.right - bounds.left - panel.offsetWidth) + 'px';
    };
    const dismiss = (event: PointerEvent) => {
      if (!panel.contains(event.target as Node) && !trigger.contains(event.target as Node)) setMenu(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenu(null);
      trigger.focus();
    };
    place();
    panel.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus({ preventScroll: true });
    window.addEventListener('resize', place);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [menu]);

  function toggleMenu(button: HTMLButtonElement, target: Selection | 'help') {
    anchor.current = button;
    setMenu(menu === target ? null : target);
  }

  useEffect(() => {
    const previous = document.activeElement;
    return () => { if (previous instanceof HTMLElement) previous.focus(); };
  }, []);
  useEffect(() => { input.current?.focus(); }, [added]);

  // A quick selection can clear results before HDW replies. Apply late images
  // by account to both lists, without making selection wait for avatar loading.
  const lookupAvatars = useCallback(async (names: string[]) => {
    if (!workspaceId) return;
    const accounts = [...new Set(names)].filter((name) => name && !requestedAvatars.current.has(name));
    if (!accounts.length) return;
    for (const account of accounts) requestedAvatars.current.add(account);
    let digests: Record<string, string> = {};
    try {
      digests = await cachedAvatars(workspaceId, accounts);
    } catch {
      for (const account of accounts) requestedAvatars.current.delete(account);
    }
    setAvatars((previous) => {
      const next = new Map(previous);
      for (const account of accounts) {
        const digest = digests[account];
        next.set(account, digest && /^[a-f0-9]{64}$/.test(digest) ? `/api/hdw/api/community/avatar/${digest}` : '');
      }
      return next;
    });
  }, [workspaceId]);

  useEffect(() => {
    if (!query.trim() || !workspaceId) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const [roster, response] = await Promise.all([
          members.current ?? loadMembers(workspaceId, signal),
          fetch('/api/hik/uedro/userList', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
            body: JSON.stringify({ userName: query.trim(), pageNo: 1, pageSize: 30 }),
          }),
        ]);
        const body = await response.json();
        if (!response.ok || body?.ok === false || !Array.isArray(body?.data?.list)) throw new Error();
        if (signal.aborted) return;
        members.current = roster;
        const people: Person[] = body.data.list;
        setResults(people);
        void lookupAvatars(people.filter((p) => !directoryImage(p)).map((p) => username(p).toLowerCase()));
      } catch {
        if (!signal.aborted) setResults('error');
      }
    }, 300);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [query, retry, workspaceId, lookupAvatars]);

  function changeQuery(value: string) {
    setError('');
    setMenu(null);
    setQuery(value);
    setResults(null);
  }

  function clearSearch() {
    changeQuery('');
    input.current?.focus();
  }

  async function addMembers() {
    if (!count || submitting || !workspaceId) return;
    clearSearch();
    const operator = getStoredUsername();
    if (!operator) {
      setError(t('workspaceInvite.errorNoSession'));
      return;
    }
    setSubmitting(true);
    try {
      const response = await fetch('/api/hdw/api/team/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: workspaceId,
          operator_member_id: await getTeamMemberId(workspaceId, operator),
          members: selected.map(({ person, role }) => ({
            username: username(person),
            displayname: person.name,
            email: person.email,
            role: canAssignRoles ? role : 'member',
          })),
        }),
      });
      const body = await response.json();
      if (!response.ok || body?.code !== 0) {
        setError(userFacingError(body?.error ?? body?.msg, t, 'workspaceInvite.submitFailed'));
        return;
      }
      setAdded(body.data?.invited ?? count);
      members.current = null;
    } catch {
      setError(t('workspaceInvite.submitFailed'));
      return;
    } finally {
      setSubmitting(false);
    }
    window.dispatchEvent(new CustomEvent('hdw:members-updated', { detail: { teamId: workspaceId } }));
    onSubmit?.();
  }

  function renderResults() {
    if (!workspaceId) return <div className={styles.empty} role="alert">{t('workspaceInvite.errorNoWorkspace')}</div>;
    if (results === 'error') return (
      <div className={styles.empty} role="alert">
        {t('workspaceInvite.searchError')}
        <Button onClick={() => { setResults(null); setRetry(retry + 1); }}>{t('workspaceInvite.retry')}</Button>
      </div>
    );
    if (!results) return <div className={styles.empty}>{t('workspaceInvite.searching')}</div>;
    if (!results.length) return (
      <div className={styles.empty}>
        <Search size={26} />
        <strong>{t('workspaceInvite.noResults')}</strong>
        {t('workspaceInvite.noResultsHint')}
      </div>
    );
    return (
      <>
        <div className={styles.heading}>{t('workspaceInvite.results', { count: results.length })}</div>
        {results.map((person) => {
          const account = username(person);
          const existing = members.current?.has(account.toLowerCase());
          const picked = selected.some((row) => username(row.person).toLowerCase() === account.toLowerCase());
          return (
            <button key={person.id} type="button" className={styles.row} data-picked={picked || undefined}
              disabled={!account || existing || picked}
              onClick={() => {
                setSelected([{ person, role: 'member' }, ...selected]);
                clearSearch();
              }}>
              <PersonLabel person={person} avatars={avatars} lookup={lookupAvatars} />
              <span className={styles.status}>
                {!account ? t('workspaceInvite.unavailable') : existing ? t('workspaceInvite.existing')
                  : picked ? <><Check size={14} />{t('workspaceInvite.picked')}</>
                  : <><Plus size={16} />{t('workspaceInvite.select')}</>}
              </span>
            </button>
          );
        })}
      </>
    );
  }

  function renderSelection() {
    if (!count) return (
      <div className={styles.empty}>
        <span className={styles.art} aria-hidden="true"><ContactRound size={26} /><Plus size={22} /></span>
        <strong>{t('workspaceInvite.empty')}</strong>
        {t('workspaceInvite.emptyHint')}
      </div>
    );
    return (
      <>
        <div className={styles.heading}>
          {t('workspaceInvite.pending', { count })}
          <span className={styles.column}>{t('workspaceInvite.projectRole')}</span>
        </div>
        {selected.map((row) => {
          const { person, role } = row;
          const label = t(`invite.role.${canAssignRoles ? role : 'member'}`);
          return (
            <div key={person.id} className={styles.row}>
              <PersonLabel person={person} avatars={avatars} lookup={lookupAvatars} />
              {canAssignRoles ? (
                <Button className={styles.role} disabled={submitting} variant="ghost" aria-haspopup="menu" aria-expanded={menu === row}
                  aria-label={t('workspaceInvite.roleFor', { name: person.name, role: label })}
                  onClick={(event) => toggleMenu(event.currentTarget, row)}>
                  {label}<ChevronDown size={13} />
                </Button>
              ) : <span>{label}</span>}
              <Button className={styles.remove} disabled={submitting} variant="ghost" size="icon" aria-label={t('workspaceInvite.remove', { name: person.name })}
                onClick={() => {
                  setError('');
                  setSelected(selected.filter((item) => item !== row));
                }}>
                <X size={14} />
              </Button>
            </div>
          );
        })}
      </>
    );
  }

  const confirmLabel = submitting ? t('workspaceInvite.sending')
    : error ? t('workspaceInvite.retryAdd', { count })
    : count ? t('workspaceInvite.confirmCount', { count }) : t('workspaceInvite.confirm');

  return (
    <Dialog className={styles.dialog} ariaLabel={t('workspaceInvite.title')} onClose={searching ? clearSearch : onClose} closeOnEscape={!menu && !submitting}>
      <DialogHeader>
        <DialogTitle>{t('workspaceInvite.title')}</DialogTitle>
        <Button variant="ghost" size="icon" disabled={submitting} data-dialog-part="close" onClick={onClose} aria-label={t('common.close')}>
          <X size={16} />
        </Button>
      </DialogHeader>
      {added !== null ? (
        <DialogBody>
          <div className={styles.empty} role="status">
            <CircleCheck size={36} className={styles.success} />
            <strong>{t('workspaceInvite.sent', { count: added })}</strong>
            {count > added && <span>{t('workspaceInvite.skipped', { count: count - added })}</span>}
            <Button className={styles.more} autoFocus variant="primary" onClick={() => {
              setSelected([]);
              setAdded(null);
            }}>
              <Plus size={16} aria-hidden="true" />
              {t('workspaceInvite.continue')}
            </Button>
          </div>
        </DialogBody>
      ) : (
        <>
          <DialogToolbar>
            <div className={styles.search}>
              <Search size={17} />
              <input disabled={submitting} ref={input} aria-label={t('workspaceInvite.search')} placeholder={t(count ? 'workspaceInvite.more' : 'workspaceInvite.search')}
                onKeyDown={(event) => {
                  if (!searching || event.nativeEvent.isComposing || !['Enter', 'ArrowDown'].includes(event.key)) return;
                  const first = list.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
                  if (event.key === 'Enter') first?.click();
                  if (event.key === 'ArrowDown') first?.focus();
                }}
                value={query} onChange={(event) => changeQuery(event.target.value)} />
              {query && <Button size="icon" variant="ghost" aria-label={t('common.clear')} onClick={clearSearch}><X size={14} /></Button>}
            </div>
          </DialogToolbar>
          <DialogBody onScroll={() => setMenu(null)} ref={list} className={styles.body} aria-live="polite" key={query}>
            {searching ? renderResults() : renderSelection()}
          </DialogBody>
          {error && <div className={styles.error} role="alert"><Info size={15} />{error}</div>}
          <DialogFooter>
            <div className={styles.secondary}>
              {searching ? (
                <Button variant="ghost" onClick={clearSearch}>
                  <ArrowLeft size={14} />{count ? t('workspaceInvite.view', { count }) : t('common.back')}
                </Button>
              ) : (
                <Button disabled={submitting} variant="ghost" aria-expanded={menu === 'help'} onClick={(event) => toggleMenu(event.currentTarget, 'help')}>
                  <Info size={14} />{t('workspaceInvite.help')}
                </Button>
              )}
            </div>
            <div data-dialog-part="actions">
              <Button disabled={submitting} onClick={onClose}>{t('common.cancel')}</Button>
              <Button variant="primary" disabled={!count || submitting} onClick={addMembers}>{confirmLabel}</Button>
            </div>
          </DialogFooter>
        </>
      )}
      {menu && (
        <div ref={popup} role={menu === 'help' ? 'group' : 'menu'} aria-label={t('workspaceInvite.help')}
          className={styles.menu} onKeyDown={(event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            const items = Array.from(event.currentTarget.querySelectorAll('button'));
            const index = items.indexOf(event.target as HTMLButtonElement);
            items[(index + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length]?.focus();
          }}>
          {roles.map((role) => {
            const description = <span>{t(`invite.role.${role}`)}<small>{t(`workspaceInvite.${role}`)}</small></span>;
            if (menu === 'help') return <div className={styles.option} key={role}>{description}</div>;
            return (
              <button key={role} className={styles.option} type="button" role="menuitem"
                aria-current={menu.role === role}
                onClick={() => {
                  setError('');
                  setSelected(selected.map((row) => row === menu ? { ...row, role } : row));
                  setMenu(null);
                  anchor.current?.focus();
                }}>
                {description}{menu.role === role && <Check size={16} />}
              </button>
            );
          })}
        </div>
      )}
    </Dialog>
  );
}
