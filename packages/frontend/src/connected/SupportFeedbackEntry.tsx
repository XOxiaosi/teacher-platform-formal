import { useId, useState } from 'react';
import type { PreviewActions } from '../preview/PreviewApp';
import { Button } from '@/components/ui/button';
import { SupportFeedback } from './SupportFeedback';

export interface SupportFeedbackEntryProps {
  /** Pass a fixed human-readable page label, never the current URL or route parts. */
  pageName: string;
  /** Optional preview-session state bridge retained for WorkspaceSupport. */
  actions?: PreviewActions;
}

/** Reusable page-local entry point for the existing support-feedback service. */
export function SupportFeedbackEntry({ pageName, actions }: SupportFeedbackEntryProps) {
  const [open, setOpen] = useState(false);
  const [openedOnce, setOpenedOnce] = useState(false);
  const panelId = useId();

  function toggle() {
    setOpen(current => !current);
    setOpenedOnce(true);
  }

  return <aside className="support-feedback-entry" aria-label="页面问题反馈入口">
    <Button type="button" variant="outline" aria-expanded={open} aria-controls={panelId} onClick={toggle}>
      {open ? '收起反馈' : '反馈此页面'}
    </Button>
    <div id={panelId} hidden={!open}>
      {openedOnce && <SupportFeedback pageName={pageName} actions={actions} showFormToggle={false} />}
    </div>
  </aside>;
}
