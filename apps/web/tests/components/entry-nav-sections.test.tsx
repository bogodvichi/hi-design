// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '../../src/i18n';
import { PersonalFuncSection } from '../../src/components/PersonalFuncSection';
import { TeamTreeSection } from '../../src/components/TeamTreeSection';

afterEach(cleanup);

describe('navigation directory sections', () => {
  it('reveals the divider after scrolling and hides it when returning to the top', () => {
    render(
      <I18nProvider initial="zh-CN">
        <TeamTreeSection workspaceItems={[]} taskNavigation={<PersonalFuncSection />} />
      </I18nProvider>,
    );
    const directory = screen.getByTestId('entry-nav-directory-scroll');
    const section = screen.getByTestId('team-tree-section');
    expect(section.getAttribute('data-scrolled')).toBe('false');

    directory.scrollTop = 1;
    fireEvent.scroll(directory);
    expect(section.getAttribute('data-scrolled')).toBe('true');

    directory.scrollTop = 0;
    fireEvent.scroll(directory);
    expect(section.getAttribute('data-scrolled')).toBe('false');
  });

  it.each([false, true])('keeps tasks and project headings in one scrollport when loading=%s', (loading) => {
    render(
      <I18nProvider initial="zh-CN">
        <TeamTreeSection
          workspaceItems={[]}
          loading={loading}
          taskNavigation={<PersonalFuncSection />}
        />
      </I18nProvider>,
    );
    const directory = screen.getByTestId('entry-nav-directory-scroll');
    expect(within(directory).getAllByRole('heading').map(heading => heading.textContent))
      .toEqual(['任务', '项目']);
    expect(within(directory).getByRole('button', { name: '个人所有' })).toBeTruthy();
    expect(within(directory).getByRole('button', { name: '分享给我的' })).toBeTruthy();
    expect(directory.contains(screen.getByRole('button', { name: '创建项目' }))).toBe(false);
  });
});
