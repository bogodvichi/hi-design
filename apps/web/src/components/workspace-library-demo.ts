import { randomUUID } from '../utils/uuid';
import { libraryKind, type WorkspaceLibraryItem } from './workspace-library-model';

// Frontend preview fixtures only; each account/project receives its own copy.
export function createWorkspaceLibraryDemo(ownerId: string, updatedBy: string, revisionName: string): WorkspaceLibraryItem[] {
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const items: WorkspaceLibraryItem[] = [];
  function add(name: string, text: string, daysAgo: number, overrides: Partial<WorkspaceLibraryItem> = {}) {
    const item: WorkspaceLibraryItem = {
      id: randomUUID(), parentId: null, name, kind: libraryKind(name), ownerId, updatedBy,
      updatedAt: now - daysAgo * day, size: new Blob([text]).size, text, ...overrides,
    };
    items.push(item);
    return item.id;
  }
  const specs = add('设计规范', '', 1, { kind: 'folder' });
  const reviews = add('项目评审', '', 2, { kind: 'folder' });
  const archive = add('历史版本', '', 7, { kind: 'folder', parentId: reviews });
  add(revisionName, `# 项目修改记录（模拟）\n\n## ${new Date(now).toLocaleDateString()} · ${updatedBy}\n\n- 确认资料库按文件类型分类，支持关键词检索。\n- 项目结论集中沉淀，修改记录置顶。\n- 评审稿已归档，下一步补充交互说明。\n`, 0, { pinned: true });
  add('项目背景与设计目标.md', '# 项目背景与设计目标\n\n本项目希望为设计团队提供统一的协作空间，让项目结论、评审材料与交付文件随时可查。\n\n## 核心目标\n\n1. 减少跨工具查找资料的时间。\n2. 让设计决策有据可循。\n3. 保留清晰的项目评审与交付记录。\n\n## 本轮范围\n\n任务协作、项目资料库、成果预览与成员管理。\n', 1);
  add('role-collaboration-and-flow.md', '# 角色与协作流程\n\n## 参与角色\n\n- 产品负责人：整理需求与验收标准。\n- 设计师：输出方案、记录设计依据。\n- 开发成员：确认实现边界，反馈技术约束。\n\n## 协作步骤\n\n需求澄清 → 方案设计 → 团队评审 → 修改确认 → 成果交付。\n\n评审结论应回写项目资料库，避免散落在对话中。\n', 2);
  add('memory-management-analysis.md', '# 项目上下文管理分析\n\n## 结论\n\n项目资料库保存经过确认的项目结论；每次讨论结束后补充修改记录。\n\n## 检索示例\n\n可搜索“评审”“设计规范”“协作流程”等关键词，也可在分类中查找文档、图片与网站链接。\n', 3);
  add('component-mapping-system.md', '# 组件映射方案\n\n## 视觉一致性\n\n项目内各 Tab 复用统一的标题区、操作按钮、分类筛选和搜索布局。\n\n## 组件规则\n\n- 主操作：上传资料。\n- 上传弹窗：先选择目录（可选）或新建文件夹，再选择文件、添加 Pixso 地址。\n- 文件操作：通过行尾菜单提供移动、重命名、下载和删除。\n- 空状态：清晰说明当前状态，避免重复导航。\n', 4);
  add('色彩与排版规范.md', '# 色彩与排版规范\n\n## 色彩\n\n正文使用中性色，品牌色用于选中与关键操作。弱化分隔线，保持内容区域清晰。\n\n## 排版\n\n标题、正文与辅助信息建立三级层次，表格行高与其他项目 Tab 保持一致。\n', 2, { parentId: specs });
  add('交互检查清单.md', '# 交互检查清单\n\n- [x] 分类与搜索可组合使用\n- [x] 文件夹支持多层嵌套\n- [x] 同级重名时保留输入并提示\n- [x] 删除前进行二次确认\n- [ ] 完成真实服务端保存对接\n', 3, { parentId: specs });
  add('第一轮评审纪要.md', '# 第一轮评审纪要\n\n## 已确认\n\n资料库沿用项目其他 Tab 的视觉结构。根目录不重复展示“全部资料”标题；进入子文件夹后再展示返回路径。\n\n## 待跟进\n\n补充上传进度、实际存储与对话引用能力的服务端对接。\n', 2, { parentId: reviews });
  add('初版方案说明.md', '# 初版方案说明\n\n该版本用于保留早期的设计方向，当前以最新评审结论为准。\n', 7, { parentId: archive });
  add('Pixso 协作入口', '外部设计协作链接示例，可在预览弹窗中打开原链接。', 3, { kind: 'website', url: 'https://pixso.cn/' });
  add('项目概览.html', '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>项目概览</title><style>body{font:16px/1.8 system-ui;padding:40px;color:#222;background:#f7f8fa}main{max-width:680px;margin:auto;background:white;border-radius:16px;padding:32px}small{color:#708265}h1{margin:8px 0 16px}li{margin:8px 0}</style><main><small>项目资料库 · 模拟原型</small><h1>让每一次设计都有据可循</h1><p>集中管理需求、设计结论与评审材料。</p><ul><li>整理项目背景与设计目标</li><li>协作评审并记录修改</li><li>归档成果与交付资源</li></ul></main></html>', 4);
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="960" height="420" viewBox="0 0 960 420"><rect width="960" height="420" fill="#f5f7f3"/><text x="64" y="80" font-family="sans-serif" font-size="28" fill="#263124">项目协作流程</text><g fill="white" stroke="#cbd5c5"><rect x="64" y="156" width="220" height="112" rx="16"/><rect x="370" y="156" width="220" height="112" rx="16"/><rect x="676" y="156" width="220" height="112" rx="16"/></g><path d="M294 212h60m-12-8 12 8-12 8m258-8h60m-12-8 12 8-12 8" fill="none" stroke="#708265" stroke-width="3"/><g font-family="sans-serif" font-size="22" fill="#263124" text-anchor="middle"><text x="174" y="220">需求澄清</text><text x="480" y="220">方案评审</text><text x="786" y="220">确认交付</text></g><text x="64" y="352" font-family="sans-serif" font-size="16" fill="#708265">模拟资料 · 用于预览图片与下载交互</text></svg>';
  const image = new File([svg], '项目协作流程.svg', { type: 'image/svg+xml' });
  add(image.name, '', 5, { kind: 'image', file: image, size: image.size, text: undefined });
  const research = add('用户研究', '', 3, { kind: 'folder' });
  const interviews = add('访谈记录', '', 4, { kind: 'folder', parentId: research });
  const delivery = add('交付资料', '', 5, { kind: 'folder' });
  const documents = [
    { parentId: null, names: ['需求范围说明', '项目里程碑计划', '功能优先级清单', '风险与待确认事项', '验收标准', '协作分工说明'] },
    { parentId: specs, names: ['组件使用规范', '间距与栅格规范', '图标使用说明', '表单交互规范', '反馈与提示规范', '响应式布局说明'] },
    { parentId: reviews, names: ['第二轮评审纪要', '第三轮评审纪要', '评审问题跟进', '方案对比结论', '可用性走查记录', '需求变更确认'] },
    { parentId: archive, names: ['导航方案初稿', '资料分类方案初稿', '早期交互讨论'] },
    { parentId: research, names: ['用户画像', '核心使用场景', '竞品分析结论', '调研问题清单', '用户反馈汇总'] },
    { parentId: interviews, names: ['产品负责人访谈', '设计师访谈', '开发成员访谈', '项目管理员访谈'] },
    { parentId: delivery, names: ['交付检查清单', '开发标注说明', '资源命名规则', '版本发布说明', '联调问题记录', '最终验收结论'] },
  ];
  for (const group of documents) {
    group.names.forEach((name, index) => {
      add(`${name}.md`, `# ${name}\n\n## 项目结论\n\n围绕项目协作、资料管理与设计交付，整理本阶段已确认的内容。\n\n## 跟进事项\n\n- 明确负责人和交付时间。\n- 完成方案核对与团队评审。\n- 将最新结论同步到项目修改记录。\n`, index + 2, { parentId: group.parentId });
    });
  }
  add('交付文件清单.csv', '名称,负责人,状态\n交互说明,设计师,已确认\n视觉规范,设计师,已交付\n验收记录,产品负责人,待复核\n', 3, { parentId: delivery });
  add('协作接口示例.json', JSON.stringify({ workspace: '设计协作项目', materials: ['设计规范', '评审结论', '交付资料'], status: 'reviewed' }, null, 2), 4, { parentId: delivery });
  // Valid ZIP containing README.txt, so the archive example can also be downloaded.
  const bundle = new File([Uint8Array.from(atob('UEsDBBQAAAAAAAAAYV2P1YnnFgAAABYAAAAKAAAAUkVBRE1FLnR4dFByb2plY3QgZGVzaWduIGFzc2V0cwpQSwECFAMUAAAAAAAAAGFdj9WJ5xYAAAAWAAAACgAAAAAAAAAAAAAAgAEAAAAAUkVBRE1FLnR4dFBLBQYAAAAAAQABADgAAAA+AAAAAAA='), char => char.charCodeAt(0))], '设计资源包.zip', { type: 'application/zip' });
  add(bundle.name, '', 2, { parentId: delivery, file: bundle, size: bundle.size, text: undefined });
  add('协作流程.drawio', '<mxfile><diagram name="协作流程"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="需求澄清 → 方案评审 → 确认交付" vertex="1" parent="1"><mxGeometry x="80" y="80" width="320" height="80" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>', 3, { parentId: delivery });
  return items;
}
