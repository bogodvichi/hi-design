import { describe, expect, it } from 'vitest';
import {
  buildPreviewFocusGuard,
  buildPreviewRedirectGuard,
  buildPreviewSandboxShim,
  PREVIEW_URL_GUARD_MAX_HTML_BYTES,
  previewHtmlHasLoadTimeLocationNavigation,
  previewHtmlNeedsDocumentUrl,
} from '../../src/runtime/preview-guards';

describe('preview document guards', () => {
  it('selects real document URLs for inline and local modules while retaining plain HTML and Babel', () => {
    expect(previewHtmlNeedsDocumentUrl('<script type="module">import "./runtime.js";</script>')).toBe(true);
    expect(previewHtmlNeedsDocumentUrl('<script type=module src="./main.js"></script>')).toBe(true);
    expect(previewHtmlNeedsDocumentUrl('<script type="module" src="https://example.com/main.js"></script>')).toBe(false);
    expect(previewHtmlNeedsDocumentUrl('<h1>Plain HTML</h1>')).toBe(false);
    expect(previewHtmlNeedsDocumentUrl('<script type="text/babel"></script><script type="module">import "./support.js";</script>')).toBe(false);
  });

  it('builds inert scripts with stable markers for transport-level deduplication', () => {
    expect(buildPreviewSandboxShim()).toContain('<script data-od-sandbox-shim>');
    expect(buildPreviewFocusGuard()).toContain('<script data-od-preview-focus-guard>');
    expect(buildPreviewRedirectGuard()).toContain('<script data-od-preview-redirect-guard>');
  });

  it('embeds the load-time redirect decision in the redirect guard', () => {
    expect(buildPreviewRedirectGuard()).toContain('BLOCK_LOAD_TIME_SCRIPT_REDIRECT = false');
    expect(buildPreviewRedirectGuard({ blockLoadTimeScriptRedirect: true }))
      .toContain('BLOCK_LOAD_TIME_SCRIPT_REDIRECT = true');
  });

  it('detects authored load-time location navigation without matching comparisons', () => {
    expect(previewHtmlHasLoadTimeLocationNavigation('<script>location.reload()</script>')).toBe(true);
    expect(previewHtmlHasLoadTimeLocationNavigation('<script>window.location = "/next"</script>')).toBe(true);
    expect(previewHtmlHasLoadTimeLocationNavigation('<script>if (location.href === expected) ready()</script>')).toBe(false);
  });

  it('keeps the URL injection limit aligned with the streaming boundary', () => {
    expect(PREVIEW_URL_GUARD_MAX_HTML_BYTES).toBe(2 * 1024 * 1024);
  });
});
