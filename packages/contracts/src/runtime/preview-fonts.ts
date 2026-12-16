// Only these HTTPS providers are treated as font stylesheets before fetching CSS.
const fontHosts = new Set([
  'fonts.googleapis.com',
  'fonts.gstatic.com',
  'use.typekit.net',
  'fonts.bunny.net',
  'fonts.cdnfonts.com',
]);

export function isApprovedFontStylesheetHref(href: string): boolean {
  if (!URL.canParse(href)) return false;
  const url = new URL(href);
  return url.protocol === 'https:' && !url.username && !url.password && fontHosts.has(url.host);
}
