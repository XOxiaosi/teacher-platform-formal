import { useState } from 'react';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { ContentWorkbench, type ContentStudent } from './teaching-content/ContentWorkbench';

/** Keep the existing toolbar entry and shell; open the teaching tools in place. */
export function ResourceLibraryEntry({ teacherId, students = [] }: { teacherId?: string; students?: ContentStudent[] }) {
  const [open, setOpen] = useState(false);
  const configured = import.meta.env.VITE_RESOURCE_LIBRARY_URL?.trim();
  let externalUrl: string | undefined;
  if (configured) {
    try {
      const url = new URL(configured, window.location.origin);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      externalUrl = url.href;
    } catch { /* The integrated library is still available. */ }
  }
  // Public images erase the desktop fallback; local desktop builds retain it.
  const { hostname, protocol } = window.location;
  if (!externalUrl && import.meta.env.VITE_PUBLIC_DEPLOYMENT !== 'true' && ['localhost', '127.0.0.1'].includes(hostname)) externalUrl = `${protocol}//${hostname}:8766/`;
  if (!teacherId) return externalUrl ? <a className="button secondary small" href={externalUrl}>教学资料库</a> : null;
  return <><button className="button secondary small" onClick={() => setOpen(true)}>教学资料库</button>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent className="teaching-content-dialog"><DialogTitle>教学资料与成果</DialogTitle><DialogDescription>资料、测评和练习使用当前教师账号保存。</DialogDescription>{open && <ContentWorkbench key={teacherId} teacherId={teacherId} students={students} externalUrl={externalUrl} />}</DialogContent></Dialog>
  </>;
}
