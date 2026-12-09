import type { SpreadsheetPreviewBorder, SpreadsheetPreviewCellStyle } from '@open-design/contracts';
import { load, type CheerioAPI } from 'cheerio/slim';
import SSF from 'ssf';

export type SpreadsheetXmlNodes = ReturnType<CheerioAPI>;

export function xmlChildren(parent: SpreadsheetXmlNodes, name: string): SpreadsheetXmlNodes {
  return parent.children().filter((_index, node) => node.name.split(':').at(-1) === name);
}

export function loadSpreadsheetXml(xml: string): CheerioAPI {
  return load(xml, { xml: true }, false);
}

const DEFAULT_THEME = [
  'FFFFFF', '000000', 'EEECE1', '1F497D', '4F81BD', 'C0504D',
  '9BBB59', '8064A2', '4BACC6', 'F79646', '0000FF', '800080',
];
const THEME_NAMES = [
  'lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4',
  'accent5', 'accent6', 'hlink', 'folHlink',
];
const DEFAULT_INDEXED_COLORS = [
  '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF',
  '000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF',
  '800000 008000 000080 808000 800080 008080 C0C0C0 808080',
  '9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF',
  '000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF',
  '00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99',
  '3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696',
  '003366 339966 003300 333300 993300 993366 333399 333333',
].join(' ').split(' ');
const BORDER_SIDES = ['top', 'right', 'bottom', 'left'] as const;
const HORIZONTAL = ['left', 'center', 'right', 'justify'] as const;
const VERTICAL = { top: 'top', center: 'middle', bottom: 'bottom' } as const;

export type WorkbookCellFormat = {
  style: SpreadsheetPreviewCellStyle;
  numberFormat: string | number;
};

function rgbHex(value: string | undefined): string | undefined {
  return value && /^(?:[\da-f]{2})?[\da-f]{6}$/i.test(value) ? value.slice(-6).toUpperCase() : undefined;
}

function themeColors(xml: string): (string | undefined)[] {
  if (!xml) return DEFAULT_THEME;
  const $ = loadSpreadsheetXml(xml);
  const theme = xmlChildren($.root(), 'theme');
  const scheme = xmlChildren(xmlChildren(theme, 'themeElements'), 'clrScheme');
  return THEME_NAMES.map((name, index) => {
    const color = xmlChildren(scheme, name).children().first();
    return rgbHex(color.attr('val')) ?? rgbHex(color.attr('lastClr')) ?? DEFAULT_THEME[index];
  });
}

function tintColor(hex: string, tint: number): string {
  if (!Number.isFinite(tint) || tint === 0 || tint < -1 || tint > 1) return '#' + hex;
  const channels = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const lightness = (Math.min(...channels) + Math.max(...channels)) / 2;
  const adjusted = tint < 0 ? lightness * (1 + tint) : lightness + (1 - lightness) * tint;
  // A tint changes HSL lightness while retaining the original hue and saturation.
  const span = 1 - Math.abs(2 * lightness - 1);
  const scale = span === 0 ? 0 : (1 - Math.abs(2 * adjusted - 1)) / span;
  return '#' + channels.map(channel =>
    Math.round(255 * Math.max(0, Math.min(1, adjusted + (channel - lightness) * scale))).toString(16).padStart(2, '0'),
  ).join('').toUpperCase();
}

function resolveColor(node: SpreadsheetXmlNodes, theme: (string | undefined)[], indexed: (string | undefined)[]): string | undefined {
  const hex = rgbHex(node.attr('rgb'))
    ?? theme[Number(node.attr('theme'))]
    ?? indexed[Number(node.attr('indexed'))];
  return hex ? tintColor(hex, Number(node.attr('tint'))) : undefined;
}

function enabled(node: SpreadsheetXmlNodes): boolean {
  const value = node.attr('val');
  return node.length > 0 && value !== '0' && value !== 'false';
}

function readBorder(side: SpreadsheetXmlNodes, color: string): SpreadsheetPreviewBorder | undefined {
  const style = side.attr('style');
  if (!style || style === 'none') return undefined;
  if (style === 'double') return { color, width: 3, line: 'double' };
  const width = style === 'thick' ? 3 : style.startsWith('medium') ? 2 : 1;
  const kind = style.toLowerCase();
  const line = kind === 'dotted' || kind === 'hair' ? 'dotted' : kind.includes('dash') ? 'dashed' : 'solid';
  return { color, width, line };
}

export function readSpreadsheetStyles(xml: string, themeXml: string) {
  const $ = loadSpreadsheetXml(xml);
  const root = xmlChildren($.root(), 'styleSheet');
  const theme = themeColors(themeXml);
  const indexedNodes = xmlChildren(xmlChildren(root, 'colors'), 'indexedColors').children();
  const indexed = DEFAULT_INDEXED_COLORS.map((hex, index) =>
    rgbHex(indexedNodes.eq(index).attr('rgb')) ?? hex,
  );
  const color = (node: SpreadsheetXmlNodes) => resolveColor(node, theme, indexed);
  const numberFormats = new Map<number, string>();
  for (const node of xmlChildren(xmlChildren(root, 'numFmts'), 'numFmt').toArray()) {
    const id = Number($(node).attr('numFmtId'));
    const format = $(node).attr('formatCode');
    if (Number.isInteger(id) && format && format.length <= 512) numberFormats.set(id, format);
  }

  const fonts = xmlChildren(xmlChildren(root, 'fonts'), 'font').toArray().map(node => {
    const font = $(node);
    const presentation: SpreadsheetPreviewCellStyle = {};
    const fontColor = color(xmlChildren(font, 'color'));
    const family = xmlChildren(font, 'name').attr('val');
    const points = Number(xmlChildren(font, 'sz').attr('val'));
    if (fontColor) presentation.color = fontColor;
    if (family && family.length <= 128 && /^[\p{L}\p{N} ._-]+$/u.test(family)) presentation.fontFamily = family;
    if (points > 0 && points <= 409) presentation.fontSize = points * 96 / 72;
    if (enabled(xmlChildren(font, 'b'))) presentation.bold = true;
    if (enabled(xmlChildren(font, 'i'))) presentation.italic = true;
    const underline = xmlChildren(font, 'u');
    if (enabled(underline) && underline.attr('val') !== 'none') presentation.underline = true;
    if (enabled(xmlChildren(font, 'strike'))) presentation.strike = true;
    return presentation;
  });
  const fills = xmlChildren(xmlChildren(root, 'fills'), 'fill').toArray().map(node => {
    const pattern = xmlChildren($(node), 'patternFill');
    return pattern.attr('patternType') === 'solid' ? color(xmlChildren(pattern, 'fgColor')) : undefined;
  });
  const borders = xmlChildren(xmlChildren(root, 'borders'), 'border').toArray().map(node => {
    const sides: NonNullable<SpreadsheetPreviewCellStyle['borders']> = {};
    for (const side of BORDER_SIDES) {
      const edge = xmlChildren($(node), side);
      const paint = readBorder(edge, color(xmlChildren(edge, 'color')) ?? '#000000');
      if (paint) sides[side] = paint;
    }
    return sides;
  });

  const bases = xmlChildren(xmlChildren(root, 'cellStyleXfs'), 'xf');
  const formats = xmlChildren(xmlChildren(root, 'cellXfs'), 'xf').toArray().map((node): WorkbookCellFormat => {
    const xf = $(node);
    const baseIndex = Number(xf.attr('xfId'));
    const base = bases.eq(Number.isInteger(baseIndex) && baseIndex >= 0 ? baseIndex : bases.length);
    function index(attribute: string, flag: string): number {
      return Number((xf.attr(flag) === '0' ? undefined : xf.attr(attribute)) ?? base.attr(attribute) ?? '0');
    }
    const style: SpreadsheetPreviewCellStyle = { ...fonts[index('fontId', 'applyFont')] };
    const fill = fills[index('fillId', 'applyFill')];
    const edges = borders[index('borderId', 'applyBorder')];
    if (fill) style.fill = fill;
    if (edges && Object.keys(edges).length) style.borders = edges;
    const override = xmlChildren(xf, 'alignment');
    const alignment = override.length && xf.attr('applyAlignment') !== '0' ? override : xmlChildren(base, 'alignment');
    const horizontal = alignment.attr('horizontal');
    if (horizontal === 'centerContinuous') style.horizontal = 'center';
    else if (HORIZONTAL.some(value => value === horizontal)) style.horizontal = horizontal as typeof HORIZONTAL[number];
    const vertical = alignment.attr('vertical');
    if (vertical === 'top' || vertical === 'center' || vertical === 'bottom') style.vertical = VERTICAL[vertical];
    if (['1', 'true'].includes(alignment.attr('wrapText') ?? '')) style.wrap = true;
    const numberFormatId = index('numFmtId', 'applyNumberFormat');
    return { style, numberFormat: numberFormats.get(numberFormatId) ?? numberFormatId };
  });
  const defaultFont = fonts[Number(bases.first().attr('fontId') ?? '0')];
  return { formats, digitWidth: Math.max(1, Math.round((defaultFont?.fontSize ?? 14.67) * 0.48)) };
}

export function formatSpreadsheetNumber(value: string, format: WorkbookCellFormat | undefined, date1904: boolean, fallback: string): string {
  if (!format || format.numberFormat === 0) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  try {
    return SSF.format(format.numberFormat, number, { date1904 });
  } catch {
    return fallback;
  }
}
