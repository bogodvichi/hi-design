import type { ModelConnection } from '@open-design/contracts';
import { AgentIcon } from './AgentIcon';
import { isLanzBaseUrl } from '../state/lanz-account';
import { apiProviderPresetInfo } from '../state/api-provider-presets';

export function ModelConnectionIcon({
  connection,
  size = 20,
}: {
  connection?: Pick<ModelConnection, 'id' | 'protocol' | 'baseUrl'>;
  size?: number;
}) {
  if (connection && (connection.id === 'lanz' || isLanzBaseUrl(connection.baseUrl)))
    return <AgentIcon id="lanz" size={size} />;
  const src = connection?.protocol === 'azure' ? '/model-icons/azure.svg'
    : connection?.protocol === 'ollama' ? '/model-icons/ollama.svg'
    : connection?.baseUrl === 'http://127.0.0.1:8000/v1' ? '/model-icons/vllm.svg'
    : connection && apiProviderPresetInfo(connection.baseUrl)?.icon;
  return (
    <img
      className="agent-icon"
      src={src || '/model-icons/model-service.svg'}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
    />
  );
}
