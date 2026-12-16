import { readFile } from 'node:fs/promises';
import { SHARE_REVIEW_LOOPBACK } from '../../../packages/contracts/src/api/auth.ts';
import { COMMENT_CARD_TEXT_CSS, installCommentCardTooltips } from '../../../packages/preview-comments/src/document.ts';
import { previewNavigation } from '../../../packages/components/src/preview-navigation.ts';

const sidebarStyles = new URL('../../../packages/components/src/preview-page-sidebar.css', import.meta.url);
const loginStyles = new URL('../../../packages/components/src/login-card.css', import.meta.url);
const primaryStyles = new URL('../../../packages/components/src/primary-button.css', import.meta.url);
const loginBackground = new URL('../../../apps/web/public/upgrade/hero-home-1440.webp', import.meta.url);
const tooltipStyles = new URL('../../../packages/components/src/tooltip.css', import.meta.url);
const toastStyles = new URL('../../../packages/components/src/operation-toast.css', import.meta.url);
const previewTemplate = new URL('../data/preview_template.html', import.meta.url);

export async function readPreviewTemplate(
  path: string | URL = previewTemplate,
  { liveReview = false } = {},
): Promise<string> {
  const [html, sidebar, tooltip, toast, login] = await Promise.all([
    readFile(path, 'utf8'),
    readPreviewSidebarStyles(),
    readFile(tooltipStyles, 'utf8'),
    readFile(toastStyles, 'utf8'),
    liveReview ? readPreviewLoginStyles() : '',
  ]);
  return html.replace('/* PREVIEW_NAV_CSS */', () => sidebar + '\n' + previewNavigation.styles)
    .replace('<!-- PREVIEW_NAV_OPEN -->', () => previewNavigation.openButton)
    .replace('<!-- PREVIEW_NAV_SIDEBAR -->', () => previewNavigation.sidebar)
    .replace('/* PREVIEW_NAV_SCRIPT */', () => previewNavigation.script)
    .replace('/*PREVIEW_LOGIN_STYLES*/', () => login)
    .replace('/*LIVE_REVIEW*/false', String(liveReview))
    .replace('/*PREVIEW_TOOLTIP_STYLES*/', () => tooltip + COMMENT_CARD_TEXT_CSS)
    .replace('/*COMMENT_CARD_TOOLTIPS*/null', () => installCommentCardTooltips.toString())
    .replace('/*PREVIEW_TOAST_STYLES*/', () => toast)
    .replace("/*DESKTOP_REVIEW_BRIDGE*/''", () => JSON.stringify(SHARE_REVIEW_LOOPBACK));
}

async function readPreviewLoginStyles(): Promise<string> {
  const [card, primary, background] = await Promise.all([
    readFile(loginStyles, 'utf8'),
    readFile(primaryStyles, 'utf8'),
    readFile(loginBackground, 'base64'),
  ]);
  return `${card}\n${primary}\n#reviewIdentity { --share-login-background: url(data:image/webp;base64,${background}); }`;
}

export function readPreviewSidebarStyles(): Promise<string> {
  return readFile(sidebarStyles, 'utf8');
}
