import { Button } from '@open-design/components';
import { useI18n } from '../i18n';
import { Icon } from './Icon';
import styles from './DesignFilesToggle.module.css';
import controls from './WorkspacePanelControls.module.css';

export function DesignFilesToggle({ collapsed, onToggle }: {
  collapsed: boolean;
  onToggle: () => void;
}) {
  const { t } = useI18n();
  const label = t(collapsed ? 'workspace.expandDesignFiles' : 'workspace.collapseDesignFiles');
  return (
    <Button
      variant="ghost"
      size="icon"
      className={`${controls.button} od-tooltip`}
      data-testid="design-files-toggle"
      aria-label={label}
      aria-expanded={!collapsed}
      aria-pressed={!collapsed}
      title={label}
      data-tooltip={label}
      data-tooltip-placement="bottom"
      data-tooltip-when-expanded="true"
      onClick={onToggle}
    >
      <Icon name="panel-left" size={16} className={styles.icon} />
    </Button>
  );
}
