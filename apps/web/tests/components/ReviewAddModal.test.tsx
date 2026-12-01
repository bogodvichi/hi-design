// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const pickerNames = vi.hoisted(() => ({ map: {} as Record<string, string> }));

vi.mock('../../src/components/PersonPicker', () => ({
  PersonPicker: ({ ariaLabel, onChange }: {
    ariaLabel: string;
    placeholder: string;
    onChange: (people: Array<{ name: string }>) => void;
  }) => (
    <button type="button" onClick={() => onChange([{ name: pickerNames.map[ariaLabel] ?? ariaLabel }])}>
      {ariaLabel}
    </button>
  ),
}));
vi.mock('../../src/auth/auth', () => ({ getStoredUserInfo: () => null, getStoredUsername: () => 'tester' }));
vi.mock('../../src/runtime/axure-export', () => ({ exportProjectAsAxureZip: vi.fn() }));
vi.mock('../../src/runtime/uedro-html-review-export', () => ({ exportProjectAsHtmlReviewZip: vi.fn() }));
vi.mock('../../src/state/projects', () => ({ getProject: vi.fn(async () => null) }));
vi.mock('../../src/providers/registry', () => ({ openExternalUrl: vi.fn() }));
vi.mock('../../src/components/uedroLaunch', () => ({
  resolveUedroLaunchUrl: vi.fn(async (targetUrl: string) => (
    targetUrl === 'https://uedro.hikvision.com.cn/uedro/html?id=html-project-1&projectid=null&projName=&projManager=null'
      ? `${targetUrl}&ticket=ST-123456`
      : null
  )),
}));

import { ReviewAddModal } from '../../src/components/ReviewAddModal';
import { TooltipLayer } from '../../src/components/TooltipLayer';
import { I18nProvider } from '../../src/i18n';
import { workspaceContextFromDirectoryItem } from '../../src/collab/useWorkspaceContext';
import { openExternalUrl } from '../../src/providers/registry';
import { resolveUedroLaunchUrl } from '../../src/components/uedroLaunch';
import { exportProjectAsAxureZip } from '../../src/runtime/axure-export';
import { exportProjectAsHtmlReviewZip } from '../../src/runtime/uedro-html-review-export';

const overviewReviewBindingPath = '/api/hik/uedro/workspaces/review-workspace/overview-review';

function chooseSubtype(label: string) {
  fireEvent.click(screen.getByRole('combobox', { name: /^评审子类型:/ }));
  fireEvent.click(screen.getByRole('option', { name: label }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  pickerNames.map = {};
});

describe('review creation', () => {
  it('disables both overview update modes when only an unrelated review exists', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === overviewReviewBindingPath) return Response.json({ uedroReviewId: null });
      if (url.endsWith('/reviewList')) return Response.json({
        ok: true, data: [{ reviewId: 'unrelated', reviewType: 12, endStatus: 0 }],
      });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<I18nProvider initial="zh-CN">
      <ReviewAddModal open onClose={() => {}} overviewWorkspaceId="review-workspace" />
    </I18nProvider>);

    expect(screen.getByRole('radio', { name: '更新评审稿' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '更新评审信息' })).toBeDisabled();
    expect(await screen.findByText('当前成果总览还没有评审单，只能新建评审')).toBeTruthy();
    expect(screen.getByRole('radio', { name: '新建评审' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '新建评审' })).toBeEnabled();
    expect(screen.getByRole('radio', { name: '更新评审稿' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '更新评审信息' })).toBeDisabled();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([overviewReviewBindingPath]);
  });

  it('loads the bound overview review directly and applies the shared update rules to it', async () => {
    const activeReview = { reviewId: 'active', reviewName: 'Active review', reviewType: 12, endStatus: 0 };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === overviewReviewBindingPath) return Response.json({ uedroReviewId: 'active' });
      if (url.endsWith('/reviewOne?reviewId=active')) return Response.json({ ok: true, data: activeReview });
      if (url.endsWith('/reviewRepeat?reviewId=active')) return Response.json({ ok: true, data: null });
      if (url.endsWith('/subProcess')) return Response.json({ ok: true, data: { list: [{ manuscriptId: 'ms-active' }] } });
      throw new Error(`Unexpected request: ${url}`);
    }));
    render(<I18nProvider initial="zh-CN">
      <ReviewAddModal open onClose={() => {}} overviewWorkspaceId="review-workspace" />
    </I18nProvider>);

    const manuscript = screen.getByRole('radio', { name: '更新评审稿' });
    await waitFor(() => expect(manuscript).toBeChecked());
    await waitFor(() => expect(screen.getByRole('button', { name: '确定' })).toBeEnabled());
    expect(manuscript).toBeEnabled();
    expect(screen.getByRole('radio', { name: '更新评审信息' })).toBeDisabled();
    expect(screen.queryByRole('combobox', { name: '选择原评审单' })).toBeNull();
  });

  it('leaves both overview updates disabled when the bound review is closed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === overviewReviewBindingPath) return Response.json({ uedroReviewId: 'closed' });
      if (url.endsWith('/reviewOne?reviewId=closed')) return Response.json({ ok: true, data: { endStatus: 3 } });
      throw new Error(`Unexpected request: ${url}`);
    }));
    render(<ReviewAddModal open onClose={() => {}} overviewWorkspaceId="review-workspace" />);
    await screen.findByText('该评审单已关闭或已完成，只能新建评审');
    expect(screen.getByRole('radio', { name: '新建评审' })).toBeChecked();
    expect(screen.getByRole('radio', { name: '更新评审稿' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '更新评审信息' })).toBeDisabled();
  });

  it.each(['overview', 'task'])('submits the selected 羽点 template with the linked IRDMS project from the %s entry', async (entry) => {
    const workspaceId = 'irdms-review-workspace';
    const fromOverview = entry === 'overview';
    const workspaceContext = workspaceContextFromDirectoryItem({
      workspaceId, workspaceName: '设计项目', workspaceType: 'team', workspaceMemberId: 'member-1',
      workspaceKind: fromOverview ? 'irdms' : undefined, role: 'owner', memberStatus: 'active', lifecycleState: 'active',
    });
    const entryProps = fromOverview ? { overviewWorkspaceId: workspaceId } : { projectId: 'task-1', entryFile: 'index.html' };
    const reviewPath = '/api/hik/uedro/reviewAddition';
    const template = { reviewname_cn: '交互设计评审', reviewname: 'UX', reviewstyle: '2', resultsmatter: '034,267' };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (fromOverview && url.endsWith(`/${workspaceId}/overview-review`)) return Response.json({ uedroReviewId: null });
      if (url === '/api/hdw/api/team/irdms-review-workspace') {
        return Response.json({ code: 0, data: { irdms_project_id: 'IRDMS-001' } });
      }
      if (url === '/api/hik/uedro/projectList') {
        expect(JSON.parse(String(init?.body))).toMatchObject({ projNumOrName: 'IRDMS-001' });
        return Response.json({ ok: true, data: { list: [
          { projNum: 'IRDMS-001-OTHER', projName: '相近项目' },
          { projNum: 'IRDMS-001', projName: '关联项目', projManager: '项目经理' },
        ] } });
      }
      if (url === '/api/projects/task-1/uedro-review') {
        return Response.json(init?.method === 'PUT'
          ? { remoteSaved: true }
          : { projectId: 'task-1', uedroReviewId: null });
      }
      if (url === '/api/projects/task-1/workspace-scope') {
        return Response.json({ scope: { kind: 'team', context: workspaceContext } });
      }
      if (url === '/api/hik/uedro/uploadManuscript') {
        return Response.json({ ok: true, data: { manuscriptId: 'manuscript-1', reviewType: '1' } });
      }
      if (url === '/api/hik/uedro/reviewName') {
        expect(JSON.parse(String(init?.body))).toEqual({ projectId: 'IRDMS-001' });
        return Response.json({ ok: true, data: JSON.stringify([template]) });
      }
      if (url === reviewPath) {
        const { reviewName } = JSON.parse(String(init?.body));
        return reviewName === JSON.stringify(template)
          ? Response.json({ ok: true, data: { manuscriptId: 'manuscript-1', reviewId: 'review-1' } })
          : Response.json({ ok: false, msg: '未知错误，请联系管理员' }, { status: 422 });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    if (!fromOverview) vi.mocked(exportProjectAsAxureZip).mockResolvedValueOnce({
      ok: true, blob: new Blob(['zip']), zipName: 'task', pageCount: 1,
    });

    try {
      const onClose = vi.fn();
      const modal = render(<ReviewAddModal open onClose={onClose} {...entryProps} workspaceContext={workspaceContext} />);
      if (fromOverview) {
        modal.rerender(<ReviewAddModal open onClose={onClose} {...entryProps}
          workspaceContext={{ ...workspaceContext, irdmsProjectId: 'IRDMS-001' }} />);
      }
      expect(await screen.findByDisplayValue('（IRDMS-001）关联项目')).toBeInTheDocument();

      chooseSubtype(fromOverview ? 'html评审' : '交互评审');
      fireEvent.click(screen.getByRole('button', { name: '评审组长' }));
      fireEvent.click(screen.getByRole('button', { name: '作者' }));
      fireEvent.click(screen.getByRole('button', { name: '核心评委' }));
      await screen.findByRole('option', { name: template.reviewname_cn });
      fireEvent.click(screen.getByRole('button', { name: '确定' }));
      expect(fetchMock.mock.calls.some(([url]) => url === reviewPath)).toBe(false);
      fireEvent.change(screen.getByRole('combobox', { name: '评审名称' }), { target: { value: JSON.stringify(template) } });
      fireEvent.click(screen.getByRole('button', { name: '确定' }));
      await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
      const submitted = fetchMock.mock.calls.find(([url]) => url === reviewPath);
      const review = JSON.parse(String(submitted?.[1]?.body));
      expect(review).toMatchObject({
        reviewModel: 1, projectId: 'IRDMS-001', projName: '关联项目', projManager: '项目经理',
        reviewName: JSON.stringify(template), reviewType: fromOverview ? '12' : '1',
      });
      expect(review.overviewWorkspaceId).toBe(fromOverview ? workspaceId : undefined);
      if (!fromOverview) {
        expect(exportProjectAsAxureZip).toHaveBeenCalledWith(expect.objectContaining({
          interactionReview: { entryFile: 'index.html', workspaceContext },
        }));
        const binding = fetchMock.mock.calls.find(([url, init]) => url === '/api/projects/task-1/uedro-review' && init?.method === 'PUT');
        expect(JSON.parse(String(binding?.[1]?.body))).toEqual({ uedroReviewId: 'review-1' });
      }
    } finally {
      localStorage.removeItem('overview-review:["tester","irdms-review-workspace"]');
    }
  });

  it('explains overview packaging and the resource timeout, and reuses the submission after reopening', async () => {
    const key = 'overview-review:["tester","review-workspace"]';
    const message = '下载评审稿所需资源超时，请重试：https://fonts.example.com/assets/notosanssc/v41/full-font-file.woff2';
    localStorage.removeItem(key);
    const reviewPath = '/api/hik/uedro/reviewAddition';
    const failure = () => Response.json({ ok: false, msg: message }, { status: 422 });
    let resolvePending!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { resolvePending = resolve; });
    const submitReview = vi.fn(async (_init?: RequestInit) => failure()).mockReturnValueOnce(pending);
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === overviewReviewBindingPath) return Response.json({ uedroReviewId: null });
      if (url === reviewPath) return submitReview(init);
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    async function submit() {
      const modal = render(
        <I18nProvider initial="zh-CN">
          <ReviewAddModal open onClose={() => {}} overviewWorkspaceId="review-workspace" />
          <TooltipLayer />
        </I18nProvider>,
      );
      await waitFor(() => expect(screen.getByRole('button', { name: '确定' })).toBeEnabled());
      chooseSubtype('html评审');
      expect(screen.queryByRole('button', { name: '上传' })).toBeNull();
      fireEvent.change(screen.getByPlaceholderText('请输入评审名称'), { target: { value: '总览方案评审' } });
      fireEvent.click(screen.getByRole('button', { name: '评审组长' }));
      fireEvent.click(screen.getByRole('button', { name: '作者' }));
      fireEvent.click(screen.getByRole('button', { name: '核心评委' }));
      fireEvent.click(screen.getByRole('button', { name: '确定' }));
      return modal;
    }
    try {
      const first = await submit();
      const status = screen.getByRole('status');
      expect(status).toHaveTextContent('正在生成并提交评审稿…');
      expect(status).toHaveTextContent('正在打包依赖文件，下载外部资源可能需要一些时间，请稍候。');
      expect(screen.getByRole('button', { name: '正在生成并提交评审稿…' })).toBeDisabled();
      resolvePending(failure());
      const alert = await screen.findByRole('alert');
      expect(screen.queryByRole('status')).toBeNull();
      expect(alert).toHaveTextContent(message);
      Object.defineProperties(alert, {
        clientWidth: { value: 240 },
        scrollWidth: { value: 240, configurable: true },
      });
      fireEvent.pointerOver(alert);
      expect(screen.queryByRole('tooltip')).toBeNull();
      fireEvent.pointerOut(alert);
      Object.defineProperty(alert, 'scrollWidth', { value: 560 });
      fireEvent.pointerOver(alert);
      expect(screen.getByRole('tooltip')).toHaveTextContent(message);
      fireEvent.pointerOut(alert);
      first.unmount();
      await submit();
      await screen.findByRole('alert');
      expect(submitReview).toHaveBeenCalledTimes(2);
      const requestIds = submitReview.mock.calls.map(([init]) => JSON.parse(String(init?.body)).requestId);
      expect(requestIds).toEqual([localStorage.getItem(key), localStorage.getItem(key)]);
      expect(requestIds[0]).toBeTruthy();
    } finally { localStorage.removeItem(key); }
  });

  it('defaults the overview to an automatically generated interaction manuscript', async () => {
    const reviewPath = '/api/hik/uedro/reviewAddition';
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === overviewReviewBindingPath) return Response.json({ uedroReviewId: null });
      if (url === reviewPath) return Response.json({ ok: true, data: { manuscriptId: 'interaction-1' } });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();
    render(<ReviewAddModal open onClose={onClose} overviewWorkspaceId="review-workspace" />);
    await waitFor(() => expect(screen.getByRole('button', { name: '确定' })).toBeEnabled());

    fireEvent.click(screen.getByRole('combobox', { name: '评审子类型: 交互评审' }));
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual([
      '交互评审', '视觉评审', '文稿评审', '表格评审', 'Pixso-Handoff', 'html评审',
    ]);
    fireEvent.click(screen.getByRole('option', { name: '交互评审' }));
    expect(document.querySelector('input[type="file"]')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('请输入评审名称'), { target: { value: '交互评审' } });
    fireEvent.click(screen.getByRole('button', { name: '评审组长' }));
    fireEvent.click(screen.getByRole('button', { name: '作者' }));
    fireEvent.click(screen.getByRole('button', { name: '核心评委' }));
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([overviewReviewBindingPath, reviewPath]);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toMatchObject({ reviewType: '1' });
  });

  it('requires a choice between matching overview documents and sends only the selected reference', async () => {
    const overviewPath = '/api/hdw/api/workspaces/review-workspace/overview';
    const reviewPath = '/api/hik/uedro/reviewAddition';
    const files = ['方案.pdf', '说明.docx', '报价.xlsx'];
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      if (url === overviewReviewBindingPath) return Response.json({ uedroReviewId: null });
      if (url === overviewPath) return Response.json({
        revision: 1, role: 'owner', canEdit: true,
        items: files.map((name, index) => ({ id: `item-${index}`, kind: 'reference', name, sourceId: `source-${index}` })),
        sources: files.map((path, index) => ({ id: `source-${index}`, path })),
      });
      if (url === reviewPath) return Response.json({ ok: true, data: { manuscriptId: 'document-1' } });
      throw new Error(`Unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const onClose = vi.fn();
    render(<ReviewAddModal open onClose={onClose} overviewWorkspaceId="review-workspace" />);
    chooseSubtype('文稿评审');
    const source = await screen.findByRole('combobox', { name: /选择成果物|Select/i });
    expect(source).toHaveTextContent('方案.pdf');
    expect(source).toHaveTextContent('说明.docx');
    expect(source).not.toHaveTextContent('报价.xlsx');
    fireEvent.change(screen.getByPlaceholderText('请输入评审名称'), { target: { value: '文稿评审' } });
    fireEvent.click(screen.getByRole('button', { name: '评审组长' }));
    fireEvent.click(screen.getByRole('button', { name: '作者' }));
    fireEvent.click(screen.getByRole('button', { name: '核心评委' }));
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(screen.getByRole('alert')).toHaveTextContent(/选择成果物|Select/i);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([overviewReviewBindingPath, overviewPath]);
    fireEvent.change(source, { target: { value: 'item-1' } });
    fireEvent.click(screen.getByRole('button', { name: '确定' }));

    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([overviewReviewBindingPath, overviewPath, reviewPath]);
    expect(JSON.parse(String(fetchMock.mock.calls[2]?.[1]?.body))).toMatchObject({ reviewType: '3', referenceId: 'item-1' });
  });

  it('作者与评审组长相同时在组长字段下提示且不提交', async () => {
    pickerNames.map['评审组长'] = '张三';
    pickerNames.map['作者'] = '张三';
    pickerNames.map['核心评委'] = '李四';
    const fetchMock = vi.fn(async () => {
      throw new Error('Unexpected request');
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<ReviewAddModal open onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('请输入评审名称'), { target: { value: '作者即组长的评审' } });
    fireEvent.click(screen.getByRole('button', { name: '评审组长' }));
    fireEvent.click(screen.getByRole('button', { name: '作者' }));
    fireEvent.click(screen.getByRole('button', { name: '核心评委' }));
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(screen.getByText('评审组长不能与作者相同')).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();

    // 修改作者解除重复后，组长字段下的提示同步清除。
    pickerNames.map['作者'] = '王五';
    fireEvent.click(screen.getByRole('button', { name: '作者' }));
    expect(screen.queryByText('评审组长不能与作者相同')).toBeNull();
  });

  it('retains a review draft after interacting with the backdrop', () => {
    const onClose = vi.fn();
    render(<ReviewAddModal open onClose={onClose} />);
    const name = screen.getByPlaceholderText('请输入评审名称') as HTMLInputElement;
    fireEvent.change(name, { target: { value: '未提交的评审' } });
    const backdrop = screen.getByRole('dialog', { name: '发起评审' }).parentElement!;
    fireEvent.mouseDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    expect(name.value).toBe('未提交的评审');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offers html评审 for both department and project review modes', () => {
    render(<ReviewAddModal open onClose={() => {}} />);
    chooseSubtype('html评审');
    expect(screen.getByRole('combobox', { name: '评审子类型: html评审' })).toBeTruthy();

    fireEvent.click(screen.getByLabelText('项目评审'));
    chooseSubtype('交互评审');
    chooseSubtype('html评审');
    expect(screen.getByRole('combobox', { name: '评审子类型: html评审' })).toBeTruthy();
  });


  it('packages the current HTML project and submits that ZIP before creating an HTML review', async () => {
    vi.mocked(exportProjectAsHtmlReviewZip).mockResolvedValue({
      ok: true,
      blob: new Blob(['ZIP with index.html and assets'], { type: 'application/zip' }),
      zipName: '可视化页面',
    });
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      requests.push({ url: path, init });
      // Project review binding read and cloud write.
      if (path.endsWith('/api/projects/project-7/uedro-review')) {
        if (String(init?.method ?? 'GET').toUpperCase() === 'PUT') {
          return {
            ok: true,
            json: async () => ({
              projectId: 'project-7',
              uedroReviewId: 'review-project-1',
              remoteSaved: true,
            }),
          };
        }
        return { ok: true, json: async () => ({ projectId: 'project-7', uedroReviewId: null }) };
      }
      if (path.endsWith('/uploadManuscript')) {
        return { ok: true, json: async () => ({ ok: true, data: { manuscriptId: 'html-project-1', reviewType: '12' } }) };
      }
      if (path.endsWith('/reviewAddition')) {
        return { ok: true, json: async () => ({ ok: true, data: 'review-project-1' }) };
      }
      throw new Error('Unexpected request: ' + path);
    }));

    render(<ReviewAddModal open onClose={() => {}} projectId="project-7" entryFile="screens/main.html" />);
    fireEvent.change(screen.getByPlaceholderText('请输入评审名称'), { target: { value: '来自当前项目的 HTML 评审' } });
    chooseSubtype('html评审');
    const sourceButton = screen.getByRole('button', { name: '来自当前任务' }) as HTMLButtonElement;
    expect(sourceButton.disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '评审组长' }));
    fireEvent.click(screen.getByRole('button', { name: '作者' }));
    fireEvent.click(screen.getByRole('button', { name: '核心评委' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '确定' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '确定' }));

    await waitFor(() => {
      expect(exportProjectAsHtmlReviewZip).toHaveBeenCalledWith({
        projectId: 'project-7',
        projectName: '',
        entryFile: 'screens/main.html',
        workspaceContext: undefined,
      });
      expect(
        requests
          .map((r) => r.url)
          .filter((u) => u.startsWith('/api/hik/uedro/')),
      ).toEqual([
        '/api/hik/uedro/uploadManuscript',
        '/api/hik/uedro/reviewAddition',
      ]);
    });
    const uploadIndex = requests.findIndex((r) => r.url.endsWith('/uploadManuscript'));
    const upload = requests[uploadIndex]!.init?.body as FormData;
    const file = upload.get('file') as File;
    expect(file.name).toBe('可视化页面.zip');
    expect(file.type).toBe('application/zip');
    expect(upload.get('excelJson')).toBe('');
    expect(upload.get('reviewType')).toBe('12');
    expect(upload.get('carrierType')).toBe('web');
    expect(upload.get('h5Size')).toBe('390x844');
    const createIndex = requests.findIndex((r) => r.url.endsWith('/reviewAddition'));
    expect(JSON.parse(String(requests[createIndex]!.init?.body))).toMatchObject({
      reviewType: '12',
      manuscriptId: 'html-project-1',
      reviewModel: 2,
    });
    // reviewAddition 成功后把**评审 id**（不是稿件 id）绑定到项目。
    const put = requests.find(
      (r) => r.url.endsWith('/api/projects/project-7/uedro-review')
        && String(r.init?.method ?? 'GET').toUpperCase() === 'PUT',
    );
    expect(put).toBeDefined();
    expect(JSON.parse(String(put!.init?.body))).toEqual({ uedroReviewId: 'review-project-1' });
    await waitFor(() => {
      expect(resolveUedroLaunchUrl).toHaveBeenCalledWith(
        'https://uedro.hikvision.com.cn/uedro/html?id=html-project-1&projectid=null&projName=&projManager=null',
      );
      expect(openExternalUrl).toHaveBeenCalledWith(
        'https://uedro.hikvision.com.cn/uedro/html?id=html-project-1&projectid=null&projName=&projManager=null&ticket=ST-123456',
      );
    });
    expect(exportProjectAsAxureZip).not.toHaveBeenCalled();
  });

  it('绑定评审单时带上项目 workspace 身份，避免 400 WORKSPACE_CONTEXT_REQUIRED', async () => {
    vi.mocked(exportProjectAsHtmlReviewZip).mockResolvedValue({
      ok: true,
      blob: new Blob(['ZIP'], { type: 'application/zip' }),
      zipName: '可视化页面',
    });
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const putHeaders: Record<string, string>[] = [];
    // 项目所属空间里的 member id 与 UI 当前上下文的 member id 不同：
    // 绑定必须用 workspace-scope 解析出的那个，否则写权限校验会拒。
    const projectContext = {
      workspaceId: 'ws-team',
      workspaceType: 'team',
      workspaceMemberId: 'member-in-project-workspace',
      role: 'owner',
      lifecycleState: 'active',
      memberStatus: 'active',
      permissions: { canShareProjects: true, canWriteSyncedFiles: true },
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      const method = String(init?.method ?? 'GET').toUpperCase();
      requests.push({ url: path, init });
      if (path.endsWith('/api/projects/project-7/workspace-scope')) {
        return { ok: true, json: async () => ({ scope: { kind: 'team', context: projectContext } }) };
      }
      if (path.endsWith('/api/projects/project-7/uedro-review')) {
        if (method === 'PUT') {
          putHeaders.push(init?.headers as Record<string, string>);
          return {
            ok: true,
            json: async () => ({
              projectId: 'project-7',
              uedroReviewId: 'review-project-1',
              remoteSaved: true,
            }),
          };
        }
        return { ok: true, json: async () => ({ projectId: 'project-7', uedroReviewId: null }) };
      }
      if (path.endsWith('/uploadManuscript')) {
        return { ok: true, json: async () => ({ ok: true, data: { manuscriptId: 'html-project-1', reviewType: '12' } }) };
      }
      if (path.endsWith('/reviewAddition')) {
        return { ok: true, json: async () => ({ ok: true, data: 'review-project-1' }) };
      }
      throw new Error('Unexpected request: ' + path);
    }));

    render(
      <ReviewAddModal
        open
        onClose={() => {}}
        projectId="project-7"
        entryFile="screens/main.html"
        workspaceContext={{
          workspaceId: 'ws-personal',
          workspaceType: 'personal',
          workspaceMemberId: 'member-ui',
          role: 'owner',
          lifecycleState: 'active',
          memberStatus: 'active',
          permissions: { canShareProjects: true, canWriteSyncedFiles: true },
        } as never}
      />,
    );
    fireEvent.change(screen.getByPlaceholderText('请输入评审名称'), { target: { value: '带工作区身份的评审' } });
    chooseSubtype('html评审');
    fireEvent.click(screen.getByRole('button', { name: '评审组长' }));
    fireEvent.click(screen.getByRole('button', { name: '作者' }));
    fireEvent.click(screen.getByRole('button', { name: '核心评委' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '确定' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '确定' }));

    await waitFor(() => expect(putHeaders).toHaveLength(1));
    expect(putHeaders[0]).toMatchObject({
      'x-od-workspace-id': 'ws-team',
      'x-od-workspace-type': 'team',
      'x-od-workspace-member-id': 'member-in-project-workspace',
      'Content-Type': 'application/json',
    });
    // 解析身份用的是 workspace-scope（项目自己的空间），不是 UI 上下文。
    expect(requests.some((r) => r.url.endsWith('/api/projects/project-7/workspace-scope'))).toBe(true);
  });

  it('重试保存任务的云端评审关联时不重复创建评审', async () => {
    vi.mocked(exportProjectAsHtmlReviewZip).mockResolvedValue({
      ok: true,
      blob: new Blob(['ZIP'], { type: 'application/zip' }),
      zipName: '可视化页面',
    });
    const onClose = vi.fn();
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    let failBinding = true;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      requests.push({ url: path, init });
      if (path.endsWith('/api/projects/project-7/uedro-review')) {
        if (String(init?.method ?? 'GET').toUpperCase() === 'PUT') {
          return failBinding
            ? Response.json({ error: { message: '保存任务评审关联失败' } }, { status: 502 })
            : Response.json({ projectId: 'project-7', uedroReviewId: 'review-project-1', remoteSaved: true });
        }
        return { ok: true, json: async () => ({ projectId: 'project-7', uedroReviewId: null }) };
      }
      if (path.endsWith('/uploadManuscript')) {
        return { ok: true, json: async () => ({ ok: true, data: { manuscriptId: 'html-project-1', reviewType: '12' } }) };
      }
      if (path.endsWith('/reviewAddition')) {
        return { ok: true, json: async () => ({ ok: true, data: 'review-project-1' }) };
      }
      throw new Error('Unexpected request: ' + path);
    }));

    render(<ReviewAddModal open onClose={onClose} projectId="project-7" entryFile="screens/main.html" />);
    fireEvent.change(screen.getByPlaceholderText('请输入评审名称'), { target: { value: '云端同步失败的评审' } });
    chooseSubtype('html评审');
    fireEvent.click(screen.getByRole('button', { name: '评审组长' }));
    fireEvent.click(screen.getByRole('button', { name: '作者' }));
    fireEvent.click(screen.getByRole('button', { name: '核心评委' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '确定' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: '确定' }));

    await screen.findByText('羽点评审已创建，云端关联保存失败，请重试');
    expect(onClose).not.toHaveBeenCalled();
    expect(resolveUedroLaunchUrl).not.toHaveBeenCalled();
    failBinding = false;
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(requests.filter(request => request.url.endsWith('/reviewAddition'))).toHaveLength(1);
    expect(requests.filter(request => request.url.endsWith('/uedro-review') && request.init?.method === 'PUT')).toHaveLength(2);
  });

  it('supports H5 carrier and dimensions when uploading an HTML ZIP', async () => {
    let uploadBody: FormData | null = null;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (!String(url).endsWith('/uploadManuscript')) throw new Error('Unexpected request');
      uploadBody = init?.body as FormData;
      return { ok: true, json: async () => ({
        ok: true, data: { manuscriptId: 'h5-1', reviewType: 12 },
      }) };
    }));
    render(<ReviewAddModal open onClose={() => {}} />);
    chooseSubtype('html评审');
    fireEvent.click(screen.getByRole('radio', { name: 'H5' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'H5尺寸' }), { target: { value: '412x915' } });
    fireEvent.click(screen.getByRole('button', { name: '上传' }));
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['ZIP'], 'h5.zip', { type: 'application/zip' })] },
    });
    await waitFor(() => expect(screen.getByText('h5.zip')).toBeTruthy());
    const formData = uploadBody as FormData | null;
    expect(formData?.get('reviewType')).toBe('12');
    expect(formData?.get('carrierType')).toBe('h5');
    expect(formData?.get('h5Size')).toBe('412x915');
  });

  it('submits the selected HTML reviewType after an HTML manuscript upload', async () => {
    const requests: Array<{ url: string; body?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      requests.push({
        url: path,
        body: path.endsWith('/reviewAddition') ? JSON.parse(String(init?.body)) : undefined,
      });
      if (path.endsWith('/uploadManuscript')) {
        return { ok: true, json: async () => ({ ok: true, data: { manuscriptId: 'html-1', reviewType: '12' } }) };
      }
      if (path.endsWith('/reviewAddition')) {
        return { ok: true, json: async () => ({ ok: true, data: 'review-1' }) };
      }
      throw new Error('Unexpected request: ' + path);
    }));

    render(<ReviewAddModal open onClose={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText('请输入评审名称'), {
      target: { value: 'HTML 评审测试' },
    });
    chooseSubtype('html评审');

    // HTML review supports both project-generated ZIPs and manual ZIP upload.
    expect((screen.getByRole('button', { name: '来自当前任务' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '上传' }));
    fireEvent.click(screen.getByRole('button', { name: '评审组长' }));
    fireEvent.click(screen.getByRole('button', { name: '作者' }));
    fireEvent.click(screen.getByRole('button', { name: '核心评委' }));

    const file = new File(['ZIP-contents'], 'page.zip', { type: 'application/zip' });
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [file] },
    });
    await waitFor(() => expect(screen.getByText('page.zip')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '确定' }));

    await waitFor(() => {
      const created = requests.find((r) => r.url.endsWith('/reviewAddition'));
      expect(created).toBeDefined();
      expect(created?.body).toMatchObject({
        reviewName: 'HTML 评审测试',
        reviewType: '12',
        manuscriptId: 'html-1',
        reviewModel: 2,
      });
    });
  });
  it('reviewAddition 没返回评审 id 时不写绑定，也不退回稿件 id', async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      const method = String(init?.method ?? 'GET').toUpperCase();
      requests.push({ url: path, method, body: init?.body });
      if (path.endsWith('/api/projects/project-9/uedro-review')) {
        return { ok: true, json: async () => ({ projectId: 'project-9', uedroReviewId: null }) };
      }
      if (path.endsWith('/uploadManuscript')) {
        return { ok: true, json: async () => ({ ok: true, data: { manuscriptId: 'ms-only', reviewType: '1' } }) };
      }
      if (path.endsWith('/reviewAddition')) {
        return { ok: true, json: async () => ({ ok: true, data: null }) };
      }
      throw new Error('Unexpected request: ' + path);
    }));
    render(<ReviewAddModal open onClose={() => {}} projectId="project-9" />);
    fireEvent.change(screen.getByPlaceholderText('请输入评审名称'), { target: { value: '无 reviewId 的评审' } });
    fireEvent.click(screen.getByRole('button', { name: '上传' }));
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['ZIP'], 'page.zip', { type: 'application/zip' })] },
    });
    await waitFor(() => expect(screen.getByText('page.zip')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: '评审组长' }));
    fireEvent.click(screen.getByRole('button', { name: '作者' }));
    fireEvent.click(screen.getByRole('button', { name: '核心评委' }));
    fireEvent.click(screen.getByRole('button', { name: '确定' }));

    await waitFor(() => expect(requests.some((r) => r.url.endsWith('/reviewAddition'))).toBe(true));
    expect(
      requests.some(
        (r) => r.url.endsWith('/api/projects/project-9/uedro-review') && r.method === 'PUT',
      ),
    ).toBe(false);
  });
});

describe('新建/更新评审模式', () => {
  function modeRadio(label: string): HTMLInputElement {
    return screen.getByLabelText(label) as HTMLInputElement;
  }

  const repeatData = {
    reviewName: '评审名称A',
    preReviewEndTime: '2026/12/01 23:59:00',
    manuscriptId: 'ms-1',
    // reviewers[0] 是组长，其余为团队评委；作者要从团队评委中剔除。
    reviewers: [
      { id: 'leader', name: '组长' },
      { id: 'judge-1', name: '评委一' },
      { id: 'author', name: '作者' },
    ],
    designers: [{ id: 'leader', name: '组长' }],
    coreReviewers: [{ id: 'core-1', name: '核心一' }],
    author: [{ id: 'author', name: '作者' }],
    copyPersons: [{ id: 'cc-1', name: '抄送一' }],
    content: '备注内容',
  };

  /** oneByReviewId 返回的评审主数据（决定"评审单是否存在"）。 */
  const reviewOneData = {
    reviewId: 'review-1',
    reviewName: '评审名称A',
    reviewType: 1,
    // 1 = 项目评审；projectId 是羽点项目号，用于更新模式只读展示项目名称。
    reviewModel: 1,
    projectId: 'PJ001',
    // 进行中的评审单（endStatus=3 表示已关闭/已完成，不能更新）。
    endStatus: 0,
    preReviewEndTimeDate: '2026-12-01T23:59:00+08:00',
  };

  function stubBindingFetch(options: {
    uedroReviewId: string | null;
    /** oneByReviewId 判定：默认取 reviewOneData，传 null 表示评审单不存在。 */
    one?: unknown;
    repeat?: { ok: boolean; data: unknown };
    reviewEdit?: { ok: boolean };
    reUpload?: { ok: boolean; data?: unknown };
    reUploadConfirm?: { ok: boolean };
    manuscripts?: Array<{ manuscriptId: string; version: number }>;
    updatedManuscripts?: Array<{ manuscriptId: string; version: number }>;
  }) {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url);
      const method = String(init?.method ?? 'GET').toUpperCase();
      let body: unknown = init?.body;
      if (typeof init?.body === 'string') {
        try {
          body = JSON.parse(init.body);
        } catch {
          body = init.body;
        }
      }
      requests.push({ url: path, method, body });
      if (path.endsWith('/uedro-review')) {
        return {
          ok: true,
          json: async () => ({ projectId: 'project-1', uedroReviewId: options.uedroReviewId }),
        };
      }
      if (path.includes('/api/hik/uedro/reviewOne')) {
        const one = options.one === undefined ? reviewOneData : options.one;
        return { ok: true, json: async () => (one == null ? { ok: false, data: null } : { ok: true, data: one }) };
      }
      if (path.endsWith('/api/hik/uedro/projectList')) {
        // 项目号反查项目名（更新模式只读展示项目名称用）。
        return {
          ok: true,
          json: async () => ({ ok: true, data: { list: [{ projNum: 'PJ001', projName: '示例项目' }] } }),
        };
      }
      if (path.includes('/api/hik/uedro/reviewRepeat')) {
        return { ok: true, json: async () => options.repeat ?? { ok: false } };
      }
      if (path.endsWith('/api/hik/uedro/subProcess')) {
        const confirmed = requests.some(request => request.url.endsWith('/reUploadConfirm'));
        const list = (confirmed ? options.updatedManuscripts : undefined) ?? options.manuscripts ?? [];
        return { ok: true, json: async () => ({ ok: true, data: { list } }) };
      }
      if (path.endsWith('/api/hik/uedro/reviewEdit')) {
        return { ok: true, json: async () => options.reviewEdit ?? { ok: true } };
      }
      if (path.endsWith('/api/hik/uedro/reUploadManuscript')) {
        return {
          ok: true,
          json: async () => options.reUpload ?? {
            ok: true,
            data: { manuscriptId: 'ms-1', middleManuscriptId: 'middle-1' },
          },
        };
      }
      if (path.endsWith('/api/hik/uedro/reUploadConfirm')) {
        return { ok: true, json: async () => options.reUploadConfirm ?? { ok: true } };
      }
      throw new Error('Unexpected request: ' + path);
    }));
    return requests;
  }

  it('没有评审单时默认新建，并禁用两个更新模式', async () => {
    stubBindingFetch({ uedroReviewId: null });
    render(<ReviewAddModal open onClose={() => {}} projectId="project-1" />);

    expect(modeRadio('新建评审').checked).toBe(true);
    expect(modeRadio('更新评审稿').checked).toBe(false);
    expect(modeRadio('更新评审信息').checked).toBe(false);

    // 探测完成后仍只能选新建，并展示提示文案。
    await waitFor(() => expect(modeRadio('新建评审').disabled).toBe(false));
    expect(modeRadio('更新评审稿').disabled).toBe(true);
    expect(modeRadio('更新评审信息').disabled).toBe(true);
    expect(screen.getByText('当前任务还没有评审单，只能新建评审')).toBeTruthy();
    // 新建模式仍显示稿件区域。
    expect(screen.getByRole('button', { name: '来自当前任务' })).toBeTruthy();
  });

  it('项目名称聚焦即用空关键字查询项目列表', async () => {
    const requests = stubBindingFetch({ uedroReviewId: null });
    render(<ReviewAddModal open onClose={() => {}} projectId="project-1" />);

    // 新建模式默认部门评审，先切到项目评审让 ProjectPicker 出现。
    fireEvent.click(screen.getByLabelText('项目评审'));
    fireEvent.focus(screen.getByPlaceholderText('请输入项目名称'));

    await waitFor(() => {
      const req = requests.find((r) => r.url.endsWith('/api/hik/uedro/projectList'));
      expect(req).toBeDefined();
      expect(req!.body).toEqual({ projNumOrName: '', processType: 1, pageNo: 1, pageSize: 10 });
    });
    // 空关键字结果以下拉形式展示，可直接点选。
    await waitFor(() => expect(screen.getByText('（PJ001）示例项目')).toBeTruthy());
  });

  it('从默认的更新评审稿切到更新评审信息时回填，仅 4 个字段可改', async () => {
    stubBindingFetch({
      uedroReviewId: 'review-1',
      repeat: { ok: true, data: repeatData },
    });
    render(<ReviewAddModal open onClose={() => {}} projectId="project-1" />);

    await waitFor(() => expect(modeRadio('更新评审稿')).toBeChecked());
    fireEvent.click(modeRadio('更新评审信息'));
    expect(modeRadio('更新评审信息')).toBeChecked();
    expect(modeRadio('更新评审稿').disabled).toBe(false);
    expect(modeRadio('更新评审信息').disabled).toBe(false);

    // 回填的只读字段：评审类型（项目/部门单选）/ 项目名称 / 评审名称（含子类型）
    // / 预计结束日期 / 评审组长 / 作者。
    const projectRadio = screen.getByLabelText('项目评审') as HTMLInputElement;
    expect(projectRadio.checked).toBe(true);
    expect(projectRadio.disabled).toBe(true);
    expect((screen.getByLabelText('部门评审') as HTMLInputElement).checked).toBe(false);
    expect((screen.getByDisplayValue('（PJ001）示例项目') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByDisplayValue('评审名称A') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole('combobox', { name: '评审子类型: 交互评审' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByDisplayValue('2026-12-01 23:59') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByDisplayValue('组长') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByDisplayValue('作者') as HTMLInputElement).disabled).toBe(true);

    // 可改字段：核心评委 / 团队评委 / 抄送人员 / 评审备注。
    expect(screen.getByRole('button', { name: '核心评委' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '团队评委' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '抄送人员' })).toBeTruthy();
    expect((screen.getByPlaceholderText('请输入备注') as HTMLTextAreaElement).disabled).toBe(false);

    // 更新评审信息不动稿件：稿件上传区域隐藏。
    expect(screen.queryByRole('button', { name: '来自当前任务' })).toBeNull();
    expect(screen.queryByRole('button', { name: '上传' })).toBeNull();
  });

  it('更新评审信息提交 reviewEdit，body 只含可改字段', async () => {
    const requests = stubBindingFetch({
      uedroReviewId: 'review-1',
      repeat: { ok: true, data: repeatData },
    });
    render(<ReviewAddModal open onClose={() => {}} projectId="project-1" />);

    await waitFor(() => expect(modeRadio('更新评审稿')).toBeChecked());
    fireEvent.click(modeRadio('更新评审信息'));
    fireEvent.click(screen.getByRole('button', { name: '确定' }));

    await waitFor(() => {
      const edit = requests.find((r) => r.url.endsWith('/api/hik/uedro/reviewEdit'));
      expect(edit).toBeDefined();
    });
    const edit = requests.find((r) => r.url.endsWith('/api/hik/uedro/reviewEdit'))!;
    expect(edit.body).toEqual({
      reviewId: 'review-1',
      preReviewEndTime: '2026/12/01 23:59:00',
      designers: [{ id: 'leader', name: '组长' }],
      // 组长在首位，团队评委中已剔除作者。
      reviewers: [
        { id: 'leader', name: '组长' },
        { id: 'judge-1', name: '评委一' },
      ],
      coreReviewers: [{ id: 'core-1', name: '核心一' }],
      copyPersons: [{ id: 'cc-1', name: '抄送一' }],
      content: '备注内容',
    });
    // 更新评审信息绝不触发稿件上传/新建接口。
    expect(requests.some((r) => r.url.endsWith('/uploadManuscript'))).toBe(false);
    expect(requests.some((r) => r.url.endsWith('/reviewAddition'))).toBe(false);
    expect(requests.some((r) => r.url.endsWith('/reUploadManuscript'))).toBe(false);
    expect(requests.some((r) => r.url.endsWith('/reUploadConfirm'))).toBe(false);
  });

  it('oneByReviewId 判定不存在（data === null）时保持新建并禁用更新模式', async () => {
    stubBindingFetch({
      uedroReviewId: 'manuscript-id-wrongly-bound',
      // 稿件 id 当评审 id 时的真实表现：oneByReviewId 返回 ok:false / data:null。
      one: null,
    });
    render(<ReviewAddModal open onClose={() => {}} projectId="project-1" />);

    await waitFor(() => expect(modeRadio('新建评审').disabled).toBe(false));
    expect(modeRadio('新建评审').checked).toBe(true);
    expect(modeRadio('更新评审稿').disabled).toBe(true);
    expect(modeRadio('更新评审信息').disabled).toBe(true);
    // 新建模式仍显示稿件区域。
    expect(screen.getByRole('button', { name: '来自当前任务' })).toBeTruthy();
  });

  it('does not allow creation while the lookup of a known review fails', async () => {
    const fetchMock = vi.fn(async (path: string) => path.endsWith('/uedro-review')
      ? Response.json({ uedroReviewId: 'existing' })
      : Response.json({ ok: false }, { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    render(<ReviewAddModal open projectId="project-1" onClose={() => {}} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('读取原评审失败');
    expect(screen.getByRole('button', { name: '确定' })).toBeDisabled();
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/api/projects/project-1/uedro-review', '/api/hik/uedro/reviewOne?reviewId=existing',
    ]);
  });

  it('绑定的评审单已关闭/已完成（endStatus=3）时禁用更新模式并提示', async () => {
    stubBindingFetch({
      uedroReviewId: 'review-1',
      one: { ...reviewOneData, endStatus: 3 },
    });
    render(<ReviewAddModal open onClose={() => {}} projectId="project-1" />);

    await waitFor(() => expect(modeRadio('新建评审').disabled).toBe(false));
    expect(modeRadio('新建评审').checked).toBe(true);
    expect(modeRadio('更新评审稿').disabled).toBe(true);
    expect(modeRadio('更新评审信息').disabled).toBe(true);
    expect(screen.getByText('该评审单已关闭或已完成，只能新建评审')).toBeTruthy();
    // 新建模式仍显示稿件区域。
    expect(screen.getByRole('button', { name: '来自当前任务' })).toBeTruthy();
  });

  it('repeat 取不到人员时只放开"更新评审稿"，用 subProcess 的最新稿件 id', async () => {
    stubBindingFetch({
      uedroReviewId: 'review-1',
      repeat: { ok: false, data: null },
      manuscripts: [
        { manuscriptId: 'ms-old', version: 1 },
        { manuscriptId: 'ms-new', version: 3 },
      ],
    });
    render(<ReviewAddModal open onClose={() => {}} projectId="project-1" />);

    await waitFor(() => expect(modeRadio('更新评审稿').checked).toBe(true));
    // 没有完整评委信息时不能进"更新评审信息"（否则会用空数组覆盖远端）。
    expect(modeRadio('更新评审信息').disabled).toBe(true);
    expect(screen.getByText('读取不到该评审的评委信息，暂时只能更新评审稿')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '上传' }));
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['ZIP'], 'page.zip', { type: 'application/zip' })] },
    });
    await waitFor(() => expect(screen.getByText('page.zip')).toBeTruthy());
  });

  it('更新评审稿：显示稿件区域、隐藏人员区域，提交走 reUploadManuscript + reUploadConfirm', async () => {
    const onClose = vi.fn();
    const requests = stubBindingFetch({
      uedroReviewId: 'review-1',
      repeat: { ok: true, data: repeatData },
    });
    render(<ReviewAddModal open onClose={onClose} projectId="project-1" />);

    await waitFor(() => expect(modeRadio('更新评审稿').checked).toBe(true));

    // 只换稿件：人员 / 抄送区域隐藏，稿件区域显示。
    expect(screen.queryByRole('button', { name: '核心评委' })).toBeNull();
    expect(screen.queryByRole('button', { name: '团队评委' })).toBeNull();
    expect(screen.queryByRole('button', { name: '抄送人员' })).toBeNull();
    expect(screen.getByRole('button', { name: '来自当前任务' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '上传' }));
    fireEvent.change(document.querySelector('input[type="file"]')!, {
      target: { files: [new File(['ZIP'], 'page.zip', { type: 'application/zip' })] },
    });
    await waitFor(() => expect(screen.getByText('page.zip')).toBeTruthy());

    const reUpload = requests.find((r) => r.url.endsWith('/reUploadManuscript'));
    expect(reUpload).toBeDefined();
    const fd = reUpload!.body as FormData;
    expect(fd.get('manuscriptId')).toBe('ms-1');

    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    await waitFor(() => {
      const confirm = requests.find((r) => r.url.endsWith('/reUploadConfirm'));
      expect(confirm).toBeDefined();
      expect(confirm!.body).toEqual({
        manuscriptId: 'ms-1',
        middleManuscriptId: 'middle-1',
        description: '备注内容',
      });
    });
    // 更新评审稿不走 reviewEdit / reviewAddition。
    expect(requests.some((r) => r.url.endsWith('/reviewEdit'))).toBe(false);
    expect(requests.some((r) => r.url.endsWith('/reviewAddition'))).toBe(false);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it('uses the latest bound HTML manuscript and opens its new version after replacing it', async () => {
    const onClose = vi.fn();
    const requests = stubBindingFetch({
      uedroReviewId: 'review-1',
      one: { ...reviewOneData, reviewType: 12 },
      repeat: { ok: true, data: { ...repeatData, manuscriptId: 'v1' } },
      manuscripts: [{ manuscriptId: 'v2', version: 2 }, { manuscriptId: 'v1', version: 1 }],
      updatedManuscripts: [{ manuscriptId: 'v3', version: 3 }, { manuscriptId: 'v2', version: 2 }],
      reUpload: { ok: true, data: { manuscriptId: 'v2', middleManuscriptId: 'v3', reviewType: '12' } },
    });
    let completeArchive!: (value: Awaited<ReturnType<typeof exportProjectAsHtmlReviewZip>>) => void;
    vi.mocked(exportProjectAsHtmlReviewZip).mockReturnValueOnce(new Promise(resolve => { completeArchive = resolve; }));
    render(<I18nProvider initial="zh-CN">
      <ReviewAddModal open onClose={onClose} projectId="project-1" entryFile="remaining.html" />
    </I18nProvider>);

    await waitFor(() => expect(modeRadio('更新评审稿')).toBeChecked());
    fireEvent.click(screen.getByRole('button', { name: '确定' }));
    expect(screen.getByRole('status')).toHaveTextContent('正在生成并提交评审稿…');
    expect(screen.getByRole('status')).toHaveTextContent('正在打包依赖文件，下载外部资源可能需要一些时间，请稍候。');
    completeArchive({ ok: true, blob: new Blob(['latest-task-zip']), zipName: 'one-page' });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(exportProjectAsHtmlReviewZip).toHaveBeenCalledWith(expect.objectContaining({
      projectId: 'project-1', entryFile: 'remaining.html',
    }));
    const upload = requests.find(request => request.url.endsWith('/reUploadManuscript'))?.body as FormData;
    expect(upload.get('manuscriptId')).toBe('v2');
    expect((upload.get('file') as File).name).toBe('one-page.zip');
    expect(requests.find(request => request.url.endsWith('/reUploadConfirm'))?.body).toMatchObject({
      manuscriptId: 'v2', middleManuscriptId: 'v3',
    });
    expect(requests.some(request => /\/(reviewEdit|reviewAddition)$/.test(request.url))).toBe(false);
    expect(resolveUedroLaunchUrl).toHaveBeenCalledWith(expect.stringContaining('/uedro/html?id=v3&'));
  });

  it('校验评审单是否存在时显示 loading', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = () => resolve(); });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const path = String(url);
      if (path.endsWith('/uedro-review')) {
        // 悬住绑定查询，让"校验中"状态可观测。
        await gate;
        return { ok: true, json: async () => ({ projectId: 'project-1', uedroReviewId: null }) };
      }
      if (path.endsWith('/api/hik/uedro/userList')) {
        return { ok: true, json: async () => ({ ok: true, data: { list: [] } }) };
      }
      throw new Error('Unexpected request: ' + path);
    }));

    render(<ReviewAddModal open onClose={() => {}} projectId="project-1" />);
    // 探测完成前：整表单 loading 遮罩，两个更新模式都不可选。
    expect(screen.getByText('正在校验评审单…')).toBeTruthy();
    expect(
      screen.getByText('正在校验评审单…').closest('[class*="loadingOverlay"]'),
    ).toBeTruthy();
    expect((screen.getByLabelText('更新评审稿') as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText('更新评审信息') as HTMLInputElement).disabled).toBe(true);

    release();
    await waitFor(() => expect(screen.queryByText('正在校验评审单…')).toBeNull());
    expect(screen.getByText('当前任务还没有评审单，只能新建评审')).toBeTruthy();
  });
});

