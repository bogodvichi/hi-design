// Infer the output only for a first turn without an explicit selection.
// A product that uses media (e.g. a photo editor) still needs the prototype strategy.
const PRODUCT = /交互|原型|可编辑|网站|应用|工具|平台|系统|小程序|组件|按钮|生成器|编辑器|播放器|上传|管理后台|仪表盘|社区|商城|软件|\b(?:html|app|website|prototype|interactive|editable|generator|editor|dashboard|button|upload)\b/i;
const SCREEN = /网页|页面|界面|登录页|首页|落地页|详情页|列表页|表单页|弹窗|\b(?:page|ui)\b/i;
const SCREEN_ASSET = /^(?:生成|画|绘制|设计|制作)(?:一张[^，,。！？\n]*|[^，,。！？\n]*(?:页|页面|界面|弹窗)的?(?:静态)?)(?:效果图|背景图|配图)(?=[，,。！! ]|$)/;
const CREATE = /^(?:生成|制作|设计|创建|画|做|绘制|出图|生图|写|撰写|输出|create\b|generate\b|make\b|draw\b|design\b|write\b)/i;
const ANSWER = /^(?:解释|分析|介绍|总结|只回答|请问|如何|为什么|怎么|什么是|explain\b|summarize\b|what is\b|how (?:do|can|to)\b)/i;

const OUTPUTS = {
  deck: /幻灯片|演示文稿|\b(?:pptx?|slides?|pitch deck|presentation)\b/i,
  document: /文档|简历|需求说明书|\b(?:docx?|pdf|prd|document|resume)\b/i,
  video: /视频|短片|\bvideo\b/i,
  audio: /音频|音乐|配音|音效|\b(?:audio|music|voiceover|sound effect)\b/i,
  image: /画一[张幅]|一张[^，。！？\n]{0,60}图(?=[，。！？,!\s]|$)|图片|图像|插画|海报|效果图|背景图|壁纸|头像|照片|配图|生图|出图|\b(?:images?|photos?|illustrations?|posters?|pictures?|wallpaper|png|jpe?g)\b/i,
};

export function inferHomeOutput(prompt: string): keyof typeof OUTPUTS | 'answer' | null {
  const brief = prompt
    .replace(/^(?:请(?!问)|帮我|给我|我想要|我要|麻烦|please\s+)*/i, '')
    .replace(/(?:不要|不用|无需|不需要)(?:生成|输出|创建)?\s*(?:HTML|文字|水印)|\b(?:no|without) (?:HTML|text|watermarks?)\b/gi, '');
  if (ANSWER.test(brief) && !/再|并|然后|生成一|制作一|\band\b/i.test(brief)) return 'answer';
  if (!CREATE.test(brief) || /不要|不用|无需|不需要|\b(?:without|not)\b/i.test(brief)) return null;
  if (PRODUCT.test(brief) || (SCREEN.test(brief) && !SCREEN_ASSET.test(brief))) return null;
  const matches = (Object.keys(OUTPUTS) as Array<keyof typeof OUTPUTS>)
    .filter((kind) => OUTPUTS[kind].test(brief));
  return matches.length === 1 ? matches[0]! : null;
}
