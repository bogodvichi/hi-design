// Poll brand extraction because status changes are delivered outside SSE.
// A failed extraction can be retried against the same brand, so keep polling
// until the design system is ready or the polling window expires.

import { useCallback, useEffect, useState } from 'react';
import type { BrandMeta, BrandStatus, ProjectMetadata } from '@open-design/contracts';
import { fetchBrands } from './brands';

const POLL_INTERVAL_MS = 5000;
// Ceiling so a stuck / abandoned extraction stops polling after ~25 minutes.
const MAX_POLLS = 300;
// When programmatic extraction is still running this long with no result, offer
// the browser-assisted fallback (alongside the immediate offer when an anti-bot
// wall is detected). 30s: past that, the deterministic harvest is almost
// certainly stuck (unreachable origin / anti-bot wall / a tab that never
// loaded), so surface the next step instead of leaving the user waiting. Mirrors
// the daemon-side stall checkpoint that posts the "needs a hand" transcript card.
const ASSIST_TIMEOUT_MS = 30_000;

function finiteTimestamp(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function extractionAttemptStallBaseline(meta: BrandMeta): { key: string; startedAt: number | null } {
  const startedAt = finiteTimestamp(meta.extractionStartedAt);
  return {
    key: `${meta.extractionAttemptId ?? ''}:${startedAt ?? ''}`,
    startedAt,
  };
}

interface BrandExtractionReadyState {
  /** The registered `user:<id>` design system to preview. */
  designSystemId: string;
}

/** A one-shot signal that ProjectView should post the "solve the wall in the
 *  browser, then Confirm" assist card into the conversation. */
export interface BrandBrowserAssistState {
  brandId: string;
  /** The page the browser tab is open to, used as the extraction base URL. */
  sourceUrl: string;
  /** Wall label ("Cloudflare") when blocked; "timeout" when it just stalled. */
  reason: string;
}

interface UseBrandExtractionStatus {
  /** Current lifecycle for the backing brand. Null while the first poll is pending. */
  status: BrandStatus | null;
  ready: BrandExtractionReadyState | null;
  /** Set once when extraction is blocked by an anti-bot wall OR has stalled past
   *  the timeout; null otherwise. ProjectView injects the assist card on it. */
  browserAssist: BrandBrowserAssistState | null;
  dismissBrowserAssist: () => void;
}

export function useBrandExtractionStatus(
  metadata: ProjectMetadata | null | undefined,
): UseBrandExtractionStatus {
  const brandId =
    metadata?.importedFrom === 'brand-extraction' ? metadata?.brandId ?? null : null;
  const [ready, setReady] = useState<BrandExtractionReadyState | null>(null);
  const [status, setStatus] = useState<BrandStatus | null>(null);
  const [browserAssist, setBrowserAssist] = useState<BrandBrowserAssistState | null>(null);

  useEffect(() => {
    setReady(null);
    setStatus(null);
    setBrowserAssist(null);
    if (!brandId) return undefined;

    let cancelled = false;
    let timer: number | undefined;
    let polls = 0;
    let assistBaselineAt = Date.now();
    let lastExtractionKey: string | null = null;
    let lastStatus: BrandStatus | null = null;

    const check = async (): Promise<void> => {
      polls += 1;
      const brands = await fetchBrands();
      if (cancelled) return;
      const summary = brands.find((b) => b.meta.id === brandId);
      const status = summary?.meta.status;
      setStatus(status ?? null);
      if (status === 'extracting' && summary) {
        const baseline = extractionAttemptStallBaseline(summary.meta);
        if (lastStatus !== 'extracting' || baseline.key !== lastExtractionKey) {
          assistBaselineAt = baseline.startedAt ?? Date.now();
          lastExtractionKey = baseline.key;
        }
      } else {
        lastExtractionKey = null;
      }
      lastStatus = status ?? null;
      const designSystemId = summary?.meta.designSystemId;
      if (status === 'ready' && designSystemId) {
        setReady({ designSystemId });
        return; // terminal — stop polling
      }

      // Offer the browser-assisted fallback once for real browser-only cases:
      // explicit anti-bot metadata, recognisable challenge/captcha failures, or
      // a still-running extraction that has crossed the stall timeout. Do not
      // treat every failed source URL as browser-assist recoverable; ordinary
      // thin/offline failures should keep the regular retry/agent next steps.
      const blocked = summary?.meta.blocked === true;
      const stoppedByUser = /stopped by the user|you stopped/i.test(summary?.meta.error ?? '');
      const antiBotFailureText = [
        summary?.meta.blockedReason,
        summary?.meta.error,
      ].filter(Boolean).join(' ');
      const failedWithAntiBotSignal =
        status === 'failed' &&
        !stoppedByUser &&
        /cloudflare|captcha|challenge|turnstile|anti[- ]?bot|bot check|access denied|verify/i.test(
          antiBotFailureText,
        );
      const stalled = status === 'extracting' && Date.now() - assistBaselineAt >= ASSIST_TIMEOUT_MS;
      if (blocked || failedWithAntiBotSignal || stalled) {
        setBrowserAssist({
          brandId,
          sourceUrl: summary?.meta.sourceUrl ?? '',
          reason:
            summary?.meta.blockedReason ??
            (blocked || failedWithAntiBotSignal ? 'Cloudflare' : 'timeout'),
        });
      }
      if (polls >= MAX_POLLS) return;
      timer = window.setTimeout(() => void check(), POLL_INTERVAL_MS);
    };

    void check();

    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [brandId]);

  const dismissBrowserAssist = useCallback(() => setBrowserAssist(null), []);

  return {
    status,
    ready,
    browserAssist,
    dismissBrowserAssist,
  };
}
