import { describe, expect, it } from 'vitest';
import { needsRepresentativePreview } from '../../src/prompts/development-contract.js';

describe('representative page stage', () => {
  const brief = '设计设备运维工作台的原型，使用 Vue 工程开发并启动预览服务，暂无需编译 HTML 成果物。只实现三个模块：工作台、设备列表和告警处置。';

  it('carries a new multi-module preview through its clarification turn', () => {
    expect(needsRepresentativePreview(brief)).toBe(true);
    expect(needsRepresentativePreview('[form answers — navigation]\n- 外层导航: 顶部导航', brief)).toBe(true);
    expect(needsRepresentativePreview('[form answers — navigation]\n- 结构: 只做一个页面', brief)).toBe(false);
  });

  it('accepts a multi-screen deliverable even if the source is one file', () => {
    expect(needsRepresentativePreview('Build three screens in one file and start the preview.')).toBe(true);
  });

  it.each([
    '分析多页面原型的启动预览为什么慢',
    '调整现有多页面原型的按钮间距并运行预览',
    '设计单页独立工作台，包含三个模块并启动预览',
    '设计三个页面，无需启动预览',
    'Create three screens, without a live preview',
    'Build a single-screen dashboard and start the preview',
    '[form answers — navigation]\n- 主题: 蓝色',
  ])('leaves ordinary verification in place for %s', request => {
    expect(needsRepresentativePreview(request)).toBe(false);
  });
});
