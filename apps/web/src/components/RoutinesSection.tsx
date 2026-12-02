import { useEffect, useMemo, useRef, useState } from 'react';
import type { Routine, RoutineRun, RoutineSchedule, Weekday } from '@open-design/contracts';

import { Icon } from './Icon';
import { CenteredLoader } from './Loading';
import { navigate } from '../router';
import { useT } from '../i18n';
import { localizeRunFailureReason } from '../i18n/runErrors';
import type { Dict } from '../i18n/types';
import { useAnalytics } from '../analytics/provider';
import { trackAutomationsClick } from '../analytics/events';
import { useWorkspaceContext } from '../collab/useWorkspaceContext';
import { workspaceProjectHeaders } from '../collab/workspace-identity';
import { listProjects } from '../state/projects';

// Shared translator signature: every sub-component in this file is module-scoped,
// so `t` from `useT()` is threaded down as a prop rather than re-hooked.
type TranslateFn = (key: keyof Dict, vars?: Record<string, string | number>) => string;

type ProjectSummary = { id: string; name: string };
type RoutineWorkspaceScope = {
  workspaceId: string;
  workspaceMemberId: string;
};

function routineWorkspaceScope(routine: Routine): RoutineWorkspaceScope | null {
  const scope = routine.context?.workspaceScope;
  const workspaceId = scope?.workspaceId?.trim() ?? '';
  const workspaceMemberId = scope?.workspaceMemberId?.trim() ?? '';
  return workspaceId && workspaceMemberId
    ? { workspaceId, workspaceMemberId }
    : null;
}

function routineWorkspaceHeaders(
  scope: RoutineWorkspaceScope | null | undefined,
): HeadersInit {
  return scope
    ? {
        'x-od-workspace-id': scope.workspaceId,
        'x-od-workspace-member-id': scope.workspaceMemberId,
      }
    : {};
}

type RoutinesSectionProps = {
  onClose?: () => void;
};

type ScheduleKind = RoutineSchedule['kind'];

// "GMT+8", "GMT-5:30", "GMT" — short label that mirrors the screenshot's
// "Shanghai (GMT+8)" pattern for legibility.
function gmtLabel(timezone: string, at = new Date()): string {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      timeZoneName: 'shortOffset',
    });
    const part = dtf.formatToParts(at).find((p) => p.type === 'timeZoneName');
    return part?.value ?? 'GMT';
  } catch {
    return 'GMT';
  }
}

function tzCityLabel(timezone: string): string {
  if (timezone === 'UTC') return 'UTC';
  const last = timezone.split('/').pop() ?? timezone;
  return last.replace(/_/g, ' ');
}

function formatTime12h(time: string, t: TranslateFn): string {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m) return time;
  const h = Number(m[1]);
  const mm = m[2];
  const suffix = h >= 12 ? t('routines.timePm') : t('routines.timeAm');
  const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
  return `${h12}:${mm} ${suffix}`;
}

function describeSchedule(
  schedule: RoutineSchedule,
  t: TranslateFn,
  nextRunAt?: number | null,
): string {
  if (schedule.kind === 'hourly') {
    const mm = String(schedule.minute).padStart(2, '0');
    return t('routines.describe.hourly', { minute: mm });
  }
  // Anchor the GMT offset to the next actual fire time so DST-observing
  // zones don't drift seasonally — a New York routine created in winter
  // would otherwise still render `GMT-5` after DST starts. When we don't
  // know the next fire (e.g. the live preview while the form is open),
  // fall back to the IANA city, which is stable year-round.
  const tz = nextRunAt
    ? gmtLabel(schedule.timezone, new Date(nextRunAt))
    : tzCityLabel(schedule.timezone);
  if (schedule.kind === 'daily') {
    return t('routines.describe.daily', {
      time: formatTime12h(schedule.time, t),
      tz,
    });
  }
  if (schedule.kind === 'weekdays') {
    return t('routines.describe.weekdays', {
      time: formatTime12h(schedule.time, t),
      tz,
    });
  }
  const day = t(`routines.weekday.long.${schedule.weekday}`);
  return t('routines.describe.weekly', {
    day,
    time: formatTime12h(schedule.time, t),
    tz,
  });
}

function formatRelative(ts: number | null | undefined): string {
  if (!ts) return '—';
  const d = new Date(ts);
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function formatRunTimestamp(ts: number): string {
  return new Date(ts).toLocaleString(undefined, {
    dateStyle: 'short',
    timeStyle: 'short',
  });
}

function runFailureReason(
  run: {
    status: RoutineRun['status'];
    error?: string | null;
    summary?: string | null;
  } | null | undefined,
  t: TranslateFn,
): string | null {
  if (!run || run.status !== 'failed') return null;
  return localizeRunFailureReason(run.error || run.summary || '', t);
}

function StatusPill({
  status,
  t,
}: {
  status: RoutineRun['status'];
  t: TranslateFn;
}) {
  return (
    <span className={`routines-status routines-status-${status}`}>
      {t(`routines.status.${status}`)}
    </span>
  );
}

function RunHistory({
  routineId,
  workspaceScope,
  refreshKey,
  onClose,
  t,
}: {
  routineId: string;
  workspaceScope: RoutineWorkspaceScope | null;
  refreshKey: number;
  onClose?: () => void;
  t: TranslateFn;
}) {
  const [runs, setRuns] = useState<RoutineRun[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/routines/${routineId}/runs?limit=10`, {
          headers: routineWorkspaceHeaders(workspaceScope),
        });
        if (!res.ok) throw new Error(`runs: ${res.status}`);
        const json = await res.json();
        if (!cancelled) setRuns(json.runs ?? []);
      } catch {
        if (!cancelled) setRuns([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    routineId,
    workspaceScope?.workspaceId,
    workspaceScope?.workspaceMemberId,
    refreshKey,
  ]);

  if (runs === null)
    return (
      <div className="routines-history-empty">
        {t('routines.runHistoryLoading')}
      </div>
    );
  if (runs.length === 0)
    return (
      <div className="routines-history-empty">{t('routines.runHistoryEmpty')}</div>
    );

  return (
    <ul className="routines-history">
      {runs.map((r) => {
        const failureReason = runFailureReason(r, t);
        return (
          <li key={r.id} className="routines-history-row">
            <StatusPill status={r.status} t={t} />
            <span className="routines-history-time">{formatRunTimestamp(r.startedAt)}</span>
            <span className="routines-history-trigger">
              {r.trigger === 'manual'
                ? t('routines.triggerManual')
                : t('routines.triggerScheduled')}
            </span>
            <button
              type="button"
              className="routines-history-link"
              onClick={() => {
                // Issue #1505: deep-link to this run's specific
                // conversation, not just the project root. Without the
                // conversation id, parallel runs that share a project
                // (reuse mode) all resolve to the same default
                // conversation in the project view, which made earlier
                // runs look "absorbed" by the latest one.
                navigate({
                  kind: 'project',
                  projectId: r.projectId,
                  conversationId: r.conversationId ?? null,
                  fileName: null,
                });
                onClose?.();
              }}
              title={t('routines.openProjectTitle')}
            >
              {t('routines.openProject')}
              <Icon name="chevron-right" size={14} />
            </button>
            {failureReason ? (
              <div className="routines-history-error">{failureReason}</div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

export function RoutinesSection({ onClose }: RoutinesSectionProps) {
  const t = useT();
  const analytics = useAnalytics();
  // Attaches the same workspace identity headers project reads already carry,
  // so the daemon's `GET /api/workspaces/:id/projects` returns the caller's
  // team projects instead of falling back to the no-scope `GET /api/projects`
  // catalog (spec 04 §10), which now only lists never-claimed projects.
  // `useWorkspaceContext` is a coalesced read shared across the nav shell, so
  // calling it again here does not fan out an extra fetch.
  //
  // `workspaceView: 'all'` below matters: this picker needs every project the
  // caller can attach an automation to (own drafts AND team-shared), not just
  // the `'drafts'` fallback `listProjects` otherwise defaults to when the view
  // is omitted (that default is right for the Home "Drafts" tab, wrong here —
  // see `workspaceProjectListViewForRoute` in App.tsx for the same per-surface
  // view choice made project-browsing routes).
  const { context: routinesWorkspaceContext } = useWorkspaceContext();
  const fireAutomation = (element: 'new_automation' | 'create' | 'save' | 'cancel' | 'run_now' | 'edit' | 'pause' | 'resume' | 'delete' | 'history') => {
    trackAutomationsClick(analytics.track, { page_name: 'automations', area: 'automations', element });
  };
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [historyTick, setHistoryTick] = useState(0);
  const refreshGenerationRef = useRef(0);

  const refresh = async () => {
    const generation = ++refreshGenerationRef.current;
    const requestWorkspaceContext = routinesWorkspaceContext;
    try {
      const [rRes, projectList] = await Promise.all([
        fetch('/api/routines', {
          headers: requestWorkspaceContext
            ? workspaceProjectHeaders(requestWorkspaceContext)
            : {},
        }),
        listProjects({ workspaceContext: requestWorkspaceContext, workspaceView: 'all' }),
      ]);
      if (!rRes.ok) throw new Error(`routines: ${rRes.status}`);
      const rJson = await rRes.json();
      if (generation !== refreshGenerationRef.current) return;
      setRoutines(rJson.routines ?? []);
      setProjects(projectList.map((p) => ({ id: p.id, name: p.name })));
      setError(null);
    } catch (err) {
      if (generation !== refreshGenerationRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (generation === refreshGenerationRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    // Re-run on workspace switch (not just mount), same as PluginsView, so the
    // project picker reflects the newly active workspace's projects instead of
    // staying stuck on whatever was visible before the context resolved.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    routinesWorkspaceContext?.workspaceId,
    routinesWorkspaceContext?.workspaceMemberId,
  ]);

  const projectsById = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of projects) map.set(p.id, p.name);
    return map;
  }, [projects]);

  const runNow = async (routine: Routine) => {
    setBusyId(routine.id);
    setError(null);
    try {
      const res = await fetch(`/api/routines/${routine.id}/run`, {
        method: 'POST',
        headers: routineWorkspaceHeaders(routineWorkspaceScope(routine)),
      });
      if (!res.ok && res.status !== 202) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `run failed: ${res.status}`);
      }
      void refresh();
      setExpandedId(routine.id);
      setHistoryTick((v) => v + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const toggleEnabled = async (routine: Routine) => {
    setBusyId(routine.id);
    try {
      const res = await fetch(`/api/routines/${routine.id}`, {
        method: 'PATCH',
        headers: {
          'content-type': 'application/json',
          ...routineWorkspaceHeaders(routineWorkspaceScope(routine)),
        },
        body: JSON.stringify({ enabled: !routine.enabled }),
      });
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `update failed: ${res.status}`);
      }
      void refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="settings-section routines-section">
      <div className="section-head">
        <div>
          <h3>{t('routines.title')}</h3>
        </div>
      </div>

      {error ? (
        <div className="settings-notice error" role="alert">
          {error}
        </div>
      ) : null}


      {loading ? (
        <div className="routines-loading">
          <CenteredLoader label={t('routines.loading')} />
        </div>
      ) : routines.length === 0 ? (
        <div className="routines-empty">
          <strong>{t('routines.empty')}</strong>
          <p>{t('routines.emptyHint')}</p>
        </div>
      ) : (
        <ul className="routines-list">
          {routines.map((r) => {
            const targetLabel =
              r.target.mode === 'reuse'
                ? t('routines.targetReuse', {
                    project:
                      projectsById.get(r.target.projectId) ?? r.target.projectId,
                  })
                : t('routines.targetCreate');
            const isBusy = busyId === r.id;
            const isExpanded = expandedId === r.id;
            const failureReason = runFailureReason(r.lastRun, t);
            return (
              <li key={r.id} className={`routines-card routines-item${r.enabled ? '' : ' is-disabled'}`}>
                <div className="routines-item-head">
                  <div className="routines-item-main">
                    <div className="routines-item-title">
                      <strong>{r.name}</strong>
                      {!r.enabled ? (
                        <span className="routines-tag">{t('routines.tagPaused')}</span>
                      ) : null}
                    </div>
                    <div className="routines-item-line">{describeSchedule(r.schedule, t, r.nextRunAt)}</div>
                    <div className="routines-item-meta">
                      <span>{targetLabel}</span>
                      <span aria-hidden>·</span>
                      <span>{t('routines.metaNext', { when: formatRelative(r.nextRunAt) })}</span>
                      {r.lastRun ? (
                        <>
                          <span aria-hidden>·</span>
                          <span>
                            {t('routines.metaLast')}{' '}
                            <StatusPill status={r.lastRun.status} t={t} />{' '}
                            {formatRelative(r.lastRun.startedAt)}
                          </span>
                        </>
                      ) : null}
                    </div>
                    {failureReason ? (
                      <div className="routines-item-error">{failureReason}</div>
                    ) : null}
                  </div>
                  <div className="routines-item-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => { fireAutomation('run_now'); runNow(r); }}
                      disabled={isBusy}
                    >
                      {t('routines.runNow')}
                    </button>

                    <button
                      type="button"
                      className="btn"
                      onClick={() => { fireAutomation(r.enabled ? 'pause' : 'resume'); toggleEnabled(r); }}
                      disabled={isBusy}
                    >
                      {r.enabled ? t('routines.pause') : t('routines.resume')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      onClick={() => { fireAutomation('history'); setExpandedId(isExpanded ? null : r.id); }}
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? t('routines.hideHistory') : t('routines.history')}
                    </button>

                  </div>
                </div>
                {isExpanded ? (
                  <div className="routines-item-history">
                    <RunHistory
                      routineId={r.id}
                      workspaceScope={routineWorkspaceScope(r)}
                      refreshKey={historyTick}
                      onClose={onClose}
                      t={t}
                    />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
