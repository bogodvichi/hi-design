import { opencodeByokModelId } from '../byok-opencode.js';
import { agentCapabilities } from '../capabilities.js';
import {
  OPENCODE_PERMISSION_CAPABILITY,
  appendOpenCodePermissionBypass,
  appendOpenCodeResumeSession,
  appendOpenCodeWorkspaceDir,
} from '../opencode-permissions.js';
import { DEFAULT_MODEL_OPTION } from './shared.js';
import type { RuntimeAgentDef } from '../types.js';

export const byokOpenCodeAgentDef = {
  id: 'byok-opencode',
  name: 'BYOK OpenCode',
  bin: 'opencode-cli',
  fallbackBins: ['opencode'],
  versionArgs: ['--version'],
  ...OPENCODE_PERMISSION_CAPABILITY,
  fallbackModels: [DEFAULT_MODEL_OPTION],
  buildArgs: (_prompt, imagePaths, _extra, options = {}, runtimeContext = {}) => {
    const args = ['run', '--format', 'json'];
    appendOpenCodeWorkspaceDir(args, runtimeContext.cwd);
    appendOpenCodePermissionBypass(
      args,
      'byok-opencode',
      runtimeContext.capabilities ?? agentCapabilities.get('byok-opencode'),
    );
    appendOpenCodeResumeSession(args, runtimeContext.resumeSessionId);
    const model = opencodeByokModelId(options.model);
    if (model) args.push('-m', model);
    if (imagePaths.length > 0) args.push('--file', ...imagePaths);
    return args;
  },
  promptViaStdin: true,
  resumesSessionViaCli: true,
  capturesSessionIdFromStream: true,
  streamFormat: 'json-event-stream',
  eventParser: 'opencode',
  externalMcpInjection: 'opencode-env-content',
  supportsCustomModel: true,
} satisfies RuntimeAgentDef;
