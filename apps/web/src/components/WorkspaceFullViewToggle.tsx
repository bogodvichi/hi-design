import { Button } from '@open-design/components';
import { useT } from '../i18n';
import controls from './WorkspacePanelControls.module.css';
import styles from './WorkspaceFullViewToggle.module.css';

export function WorkspaceFullViewToggle({ active = false, onToggle }: {
  active?: boolean;
  onToggle: () => void;
}) {
  const t = useT();
  const label = t(active ? 'workspace.exitFullView' : 'workspace.enterFullView');
  return (
    <Button
      variant="ghost"
      size={active ? 'default' : 'icon'}
      className={`${controls.button}${active ? ` ${styles.exitButton}` : ''} od-tooltip`}
      data-testid={active ? 'workspace-focus-toggle' : 'design-files-full-view-toggle'}
      aria-label={label}
      aria-pressed={active}
      title={label}
      data-tooltip={label}
      data-tooltip-placement="bottom"
      onClick={onToggle}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 48 48"
        fill="none"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        <path d={active ? 'M44 20H28V4' : 'M22 42H6V26'} />
        <path d={active ? 'M4 28H20V44' : 'M26 6H42V22'} />
      </svg>
      {active ? <span>{label}</span> : null}
    </Button>
  );
}
