import { useState } from 'react';
import { MessageSquare, X } from 'lucide-react';
import type { PreviewActions } from '../preview/PreviewApp';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { SupportFeedback } from './SupportFeedback';
import './support-feedback-entry.css';

export interface SupportFeedbackEntryProps {
  /** Pass a fixed human-readable page label, never the current URL or route parts. */
  pageName: string;
  actions?: PreviewActions;
}

/** Header entry; the portal keeps the form outside the fixed-height toolbar. */
export function SupportFeedbackEntry({ pageName, actions }: SupportFeedbackEntryProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ui, setUi] = useState<Record<string, unknown>>({});
  return <div className="support-feedback-entry">
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next); }}>
      <DialogTrigger asChild><Button type="button" variant="ghost" size="sm" aria-label="反馈此页面"><MessageSquare size={16} aria-hidden="true" /><span>反馈此页面</span></Button></DialogTrigger>
      <DialogContent className="support-feedback-dialog" showCloseButton={false} onEscapeKeyDown={event => { if (busy) event.preventDefault(); }} onInteractOutside={event => { if (busy) event.preventDefault(); }}>
        <div className="support-feedback-dialog-heading"><DialogTitle>反馈此页面</DialogTitle><Button type="button" variant="ghost" size="icon" aria-label="关闭反馈" disabled={busy} onClick={() => setOpen(false)}><X aria-hidden="true" /></Button></div>
        <DialogDescription>描述遇到的问题或建议，提交前可核对内容。</DialogDescription>
        <SupportFeedback pageName={pageName} actions={actions ?? { ui, setUi }} showFormToggle={false} onBusyChange={setBusy} />
      </DialogContent>
    </Dialog>
  </div>;
}
