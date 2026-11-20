import type { ModelConnection } from '@open-design/contracts';
import { AgentIcon } from './AgentIcon';
import { modelProviderIconSrc } from './modelProviderIcon';
import { isLanzBaseUrl } from '../state/lanz-account';

export function ModelConnectionIcon({
  connection,
  size = 20,
}: {
  connection?: Pick<ModelConnection, 'id' | 'protocol' | 'baseUrl'>;
  size?: number;
}) {
  if (!connection) return <AgentIcon id="api" size={size} />;
  if (connection.id === 'lanz' || isLanzBaseUrl(connection.baseUrl))
    return <AgentIcon id="lanz" size={size} />;
  let host = '';
  try {
    host = new URL(connection.baseUrl).hostname;
  } catch {
    /* Unsaved URL. */
  }
  const vendor = host.split('.').find((part) => modelProviderIconSrc(part));
  const src = modelProviderIconSrc(
    vendor ??
      (connection.protocol === 'google' ? 'gemini' : connection.protocol),
  );
  return src ? (
    <img
      className="agent-icon"
      src={src}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
    />
  ) : (
    <AgentIcon id={connection.protocol} size={size} />
  );
}
