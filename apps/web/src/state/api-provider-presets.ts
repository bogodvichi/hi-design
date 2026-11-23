// Provider identity comes from the gateway, independently of its API protocol.
// Additional brand marks are vendored from https://github.com/lobehub/lobe-icons.
// Offline suggestions verified against the public catalog or provider documentation.
const miniMaxModels = ['MiniMax-M3.1-Flash', 'MiniMax-M3'];
const providers: Record<string, { icon?: string; catalog?: string; fallbackModels?: string[] }> = {
  'api.openai.com': { icon: '/model-icons/openai.svg', catalog: 'openai', fallbackModels: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna'] },
  'api.anthropic.com': { icon: '/agent-icons/claude.svg', catalog: 'anthropic', fallbackModels: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'] },
  'generativelanguage.googleapis.com': { icon: '/model-icons/google-gemini.svg', catalog: 'google', fallbackModels: ['gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'] },
  'openrouter.ai': { icon: '/model-icons/openrouter.svg', catalog: 'openrouter', fallbackModels: ['openai/gpt-6.2-sol', 'google/gemini-4-neon', 'openai/gpt-6.2-astra-pro'] },
  'api.deepseek.com': { icon: '/agent-icons/deepseek.svg', catalog: 'deepseek', fallbackModels: ['deepseek-flash', 'deepseek-v4-pro'] },
  'api.minimax.io': { icon: '/model-icons/minimax.svg', catalog: 'minimax', fallbackModels: miniMaxModels },
  'api.minimaxi.com': { icon: '/model-icons/minimax.svg', catalog: 'minimax-cn', fallbackModels: miniMaxModels },
  'api.siliconflow.cn': { icon: '/model-icons/siliconflow.svg', catalog: 'siliconflow-cn' },
  'api.siliconflow.com': { icon: '/model-icons/siliconflow.svg', catalog: 'siliconflow' },
  'api.ppinfra.com': { icon: '/model-icons/ppio.svg' },
  'api.ppio.com': { icon: '/model-icons/ppio.svg' },
  'integrate.api.nvidia.com': { icon: '/model-icons/nvidia.svg', catalog: 'nvidia' },
  'api.stepfun.ai': { icon: '/model-icons/stepfun.svg', catalog: 'stepfun-ai' },
  'api.mistral.ai': { icon: '/model-icons/mistral.svg', catalog: 'mistral' },
  'api.x.ai': { icon: '/model-icons/x.svg', catalog: 'xai' },
  'api.together.xyz': { icon: '/model-icons/together.svg', catalog: 'togetherai' },
  'router.huggingface.co': { icon: '/model-icons/huggingface.svg', catalog: 'huggingface' },
  'dashscope.aliyuncs.com': { icon: '/agent-icons/qwen.svg', catalog: 'alibaba-cn' },
  'ark.cn-beijing.volces.com': { icon: '/model-icons/bytedance.svg', catalog: 'volcengine' },
  'qianfan.baidubce.com': { icon: '/model-icons/baidu.svg', fallbackModels: ['ernie-light-dt-1.0', 'ernie-5.5-flash-preview'] },
  'token-plan-cn.xiaomimimo.com': { icon: '/agent-icons/mimo.svg', catalog: 'xiaomi-token-plan-cn' },
  'api.moonshot.cn': { icon: '/agent-icons/kimi.svg', catalog: 'moonshotai-cn' },
  'open.bigmodel.cn': { icon: '/agent-icons/glm.svg', catalog: 'zhipuai' },
  'ollama.com': { icon: '/model-icons/ollama.svg', catalog: 'ollama-cloud' },
  'aihubmix.com': { icon: '/model-icons/aihubmix.svg', catalog: 'aihubmix' },
};

export function apiProviderPresetInfo(baseUrl: string) {
  try {
    const host = new URL(baseUrl).hostname;
    return Object.hasOwn(providers, host) ? providers[host] : undefined;
  } catch {
    return undefined;
  }
}
