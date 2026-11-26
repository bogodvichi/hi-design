import type { WorkspaceDirectoryItem } from '@open-design/contracts';
import { RemixIcon } from './RemixIcon';
import styles from './WorkspaceProjectIcon.module.css';

// Material Design 2014, shade 500. The workspace ID keeps the color stable
// across list reorders and reloads.
const WORKSPACE_ICON_COLORS = [
  '#2196F3', '#9C27B0', '#009688', '#F44336',
  '#FF9800', '#00BCD4', '#3F51B5', '#E91E63',
  '#4CAF50', '#FFC107', '#03A9F4', '#673AB7',
];

function workspaceIconColor(workspaceId: string): string {
  let hash = 0;
  for (let i = 0; i < workspaceId.length; i++) {
    hash = ((hash << 5) - hash + workspaceId.charCodeAt(i)) | 0;
  }
  return WORKSPACE_ICON_COLORS[Math.abs(hash) % WORKSPACE_ICON_COLORS.length] ?? '#2196F3';
}

interface WorkspaceProjectIconProps extends Pick<WorkspaceDirectoryItem, 'workspaceId' | 'workspaceKind'> {
  className?: string;
}

export function WorkspaceProjectIcon({ workspaceId, workspaceKind, className }: WorkspaceProjectIconProps) {
  const color = workspaceIconColor(workspaceId);
  const iconClassName = className ? `${styles.icon} ${className}` : styles.icon;
  return (
    <span
      className={iconClassName}
      style={{ backgroundColor: color }}
      aria-hidden="true"
    >
      {workspaceKind === 'irdms' ? (
        <svg width="16" height="16" viewBox="0 0 72 72" fill="currentColor" focusable="false">
          <circle cx="19.2" cy="22.6" r="4.1" />
          <rect x="15.6" y="29.1" width="7.6" height="27.9" rx="1" />
          <path
            fillRule="evenodd"
            d="M31.2 20.1h14.2c7.7 0 12.1 4.2 12.1 11.1 0 5.1-2.5 8.8-7 10.3l7.1 13.7c.5.9 0 1.8-1 1.8h-5.7c-.5 0-.9-.3-1.1-.7l-6.6-13.7h-6.3v13.3c0 .6-.5 1.1-1.1 1.1h-4.6c-.6 0-1.1-.5-1.1-1.1V21.2c0-.6.5-1.1 1.1-1.1Zm5.7 6.3v10.2h7.5c3.7 0 5.5-1.9 5.5-5.1 0-3.3-1.8-5.1-5.5-5.1h-7.5Z"
          />
        </svg>
      ) : (
        <RemixIcon name="cloud-fill" size={12} />
      )}
    </span>
  );
}
