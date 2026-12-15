import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';
import {
  BROWSER_CANCEL_PICKER_SCRIPT,
  browserApplyStyleScript,
  browserApplyTextScript,
  browserElementPickerScript,
  browserMeasureTargetsScript,
  type BrowserElementSnapshot,
} from '../../src/components/design-browser-tools';

it('picks content in a preview frame and keeps measuring and editing the same element', async () => {
  const { window } = new JSDOM('<iframe id="content"></iframe>', {
    url: 'http://localhost/',
    runScripts: 'outside-only',
  });
  const frame = window.document.querySelector('iframe')!;
  const button = frame.contentDocument!.createElement('button');
  button.id = 'attendance';
  button.textContent = 'Attendance';
  frame.contentDocument!.body.append(button);
  Object.defineProperties(frame, {
    clientWidth: { value: 600 }, clientHeight: { value: 450 },
    offsetWidth: { value: 600 }, offsetHeight: { value: 450 },
  });
  frame.getBoundingClientRect = () => new window.DOMRect(250, 50, 600, 450);
  button.getBoundingClientRect = () => new window.DOMRect(20, 30, 100, 40);
  try {
    const selection = window.eval(browserElementPickerScript('preview', window.location.href)) as Promise<BrowserElementSnapshot | null>;
    button.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 22, clientY: 35 }));
    const outline = window.document.querySelector<HTMLElement>('[data-open-design-browser-picker-outline]');
    expect(outline?.style.left).toBe('270px');
    expect(outline?.style.top).toBe('80px');
    expect(outline?.style.pointerEvents).toBe('none');
    expect(button.className).toBe('');
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, clientX: 22, clientY: 35 }));
    const picked = await selection;
    expect(picked).toMatchObject({
      text: 'Attendance',
      position: { x: 270, y: 80, width: 100, height: 40 },
      hoverPoint: { x: 272, y: 85 },
    });
    expect(window.document.querySelector('[data-open-design-browser-picker-outline]')).toBeNull();
    const { elementId, selector } = picked!;
    expect(window.eval(browserApplyTextScript(selector, 'Updated'))).toBe(true);
    expect(window.eval(browserApplyStyleScript(selector, 'color', 'red'))).toBe(true);
    expect(button.style.color).toBe('red');
    expect(window.eval(browserMeasureTargetsScript('preview', [{ elementId, selector, key: 'active' }]))).toMatchObject([
      { text: 'Updated', position: picked!.position },
    ]);
  } finally {
    window.eval(BROWSER_CANCEL_PICKER_SCRIPT);
    window.close();
  }
});
