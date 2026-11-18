// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../src/i18n';
import { PersonPicker } from '../../src/components/PersonPicker';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('PersonPicker editable members', () => {
  it('keeps the add input available and lets every selected member be removed', () => {
    const onChange = vi.fn();
    render(
      <I18nProvider initial="zh-CN">
        <PersonPicker
          multiple
          selected={[
            {
              id: 'HZ1',
              name: '王诗源 / wangshiyuan',
              englishName: 'wangshiyuan',
              source: 'irdms',
            },
            { id: 'HZ2', name: 'Alice' },
          ]}
          onChange={onChange}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole('textbox')).toBeTruthy();
    expect(screen.getByRole('button', { name: '移除 王诗源 / wangshiyuan' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '移除 Alice' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '移除 王诗源 / wangshiyuan' }));
    expect(onChange).toHaveBeenCalledWith([{ id: 'HZ2', name: 'Alice' }]);
  });

  it('reports a duplicate instead of adding the same person again', async () => {
    const onChange = vi.fn();
    const onDuplicate = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      data: { list: [{ id: 'HZ1', name: 'Alice', email: 'alice@example.com' }] },
    })));

    render(
      <I18nProvider initial="zh-CN">
        <PersonPicker
          multiple
          selected={[{ id: 'HZ1', name: 'Alice', email: 'alice@example.com' }]}
          onChange={onChange}
          onDuplicate={onDuplicate}
        />
      </I18nProvider>,
    );

    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Alice' } });
    const option = await screen.findByRole('button', { name: 'Alice' });
    fireEvent.click(option);

    expect(onDuplicate).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });
});
