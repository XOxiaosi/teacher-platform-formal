import { useEffect, useRef, useState } from 'react';
import { readDraft, writeDraft, type AssistantDraft } from './drafts';
import { AssistantComposer } from './AssistantComposer';
import { ConversationPanel } from './ConversationPanel';
import { useConversationList } from './useConversationList';
import { useAssistantMessages } from './useAssistantMessages';
import type { AssistantTransport } from './transport';
import './assistant.css';
import { Button } from '@/components/ui/button';
import { LoaderCircle, Sparkles } from 'lucide-react';
import { MaterialUpload } from '../captures/MaterialUpload';

interface Props {
  teacherId: string;
  transport?: AssistantTransport;
  /** Isolated review views may show in-memory actions; formal views keep test-only confirmations read-only. */
  presentationMode?: 'formal' | 'sample';
  /** Reload formal workspace data after a durable assistant outcome. */
  onWorkspaceRefresh?: () => Promise<void>;
  runtimeCheckState?: 'checking' | 'ready' | 'error';
  onRuntimeRefresh?: () => void;
  onExcelOpen?: () => void;
}

const EMPTY_DRAFT_SCOPE = '__persistent_conversation__';

function AssistantHeader() {
  return <header className="assistant-topbar">
    <div className="assistant-brand"><span><Sparkles size={16} /></span><strong>教学助手</strong></div>
  </header>;
}

function Welcome({ teacherId, available, busy, error, onSend, materials, onMaterialSaved, onExcelOpen }: {
  teacherId: string;
  available: boolean;
  busy: boolean;
  error: string;
  onSend: (draft: AssistantDraft) => Promise<void>;
  materials: boolean;
  onMaterialSaved: (conversationId?: string) => void;
  onExcelOpen?: () => void;
}) {
  return <section className="assistant-welcome" aria-label="教学助手对话">
    <div className="assistant-welcome-copy"><span className="assistant-welcome-orb"><Sparkles size={22} /></span><h1>今天想一起完成什么？</h1><p>直接说出目标，我会结合已有对话继续处理。</p></div>
    <AssistantComposer teacherId={teacherId} draftScope={EMPTY_DRAFT_SCOPE} available={available} busy={busy} error={error} onSend={onSend} welcome attachments={materials && <MaterialUpload teacherId={teacherId} inAssistant compact onSaved={onMaterialSaved} onExcelOpen={onExcelOpen} />} />
  </section>;
}

function AccountWorkspace({ teacherId, transport, presentationMode = 'formal', onWorkspaceRefresh, runtimeCheckState = 'ready', onRuntimeRefresh, onExcelOpen }: Props) {
  const available = Boolean(transport) && transport?.runtimeAvailability !== 'unavailable' && runtimeCheckState === 'ready';
  const list = useConversationList(teacherId, 'active', transport);
  const { messages, send } = useAssistantMessages(teacherId, transport);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversationResolved, setConversationResolved] = useState(false);
  const [startError, setStartError] = useState('');
  const startLock = useRef(false);

  useEffect(() => {
    if (list.busy || !list.loaded || list.error || conversationResolved) return;
    setConversationResolved(true);
    const latest = list.items[0];
    if (latest) setConversationId(latest.id);
  }, [conversationResolved, list.busy, list.error, list.items, list.loaded]);

  const startFromDraft = async (draft: AssistantDraft) => {
    if (!available || startLock.current || list.creating || !draft.text.trim()) return;
    startLock.current = true;
    setStartError('');
    try {
      const id = await list.create();
      if (!id) {
        setStartError('暂时无法开始对话，请重新读取后再试。');
        return;
      }
      writeDraft(teacherId, id, draft);
      if (readDraft(teacherId, EMPTY_DRAFT_SCOPE).requestId === draft.requestId) {
        writeDraft(teacherId, EMPTY_DRAFT_SCOPE, { text: '', requestId: crypto.randomUUID() });
      }
      setConversationId(id);
      setConversationResolved(true);
      await send(id, draft);
    } finally {
      startLock.current = false;
    }
  };

  const retryList = () => {
    setConversationResolved(false);
    setConversationId(null);
    void list.load();
  };

  return <div className="assistant-workspace">
    <AssistantHeader />
    {!available && <div className="assistant-runtime-notice" role={runtimeCheckState === 'checking' ? 'status' : 'alert'}>
      <p>{runtimeCheckState === 'checking' ? '正在检查 AI 服务…' : runtimeCheckState === 'error' ? '暂时无法检查 AI 服务，请重新检查后发送。输入内容会保留。' : 'AI 服务暂不可用，暂时无法发送新消息。已有对话和输入内容会保留。'}</p>
      {onRuntimeRefresh && <Button type="button" size="sm" variant="outline" disabled={runtimeCheckState === 'checking'} onClick={onRuntimeRefresh}>重新检查</Button>}
    </div>}
    <div className="assistant-chat-shell">
      {list.busy || !list.loaded
        ? <section className="assistant-loading-state" role="status"><LoaderCircle size={17} className="assistant-spin" />正在载入对话…</section>
        : list.error
          ? <section className="assistant-load-error" role="alert"><p>暂时无法读取已有对话，内容没有更改。</p><Button type="button" variant="outline" onClick={retryList}>重新读取</Button></section>
          : !conversationResolved
            ? <section className="assistant-loading-state" role="status"><LoaderCircle size={17} className="assistant-spin" />正在载入对话…</section>
            : conversationId
            ? <ConversationPanel key={conversationId} teacherId={teacherId} conversationId={conversationId} transport={transport} presentationMode={presentationMode} messageState={messages[conversationId]} send={send} onWorkspaceRefresh={onWorkspaceRefresh} onExcelOpen={onExcelOpen} />
            : <Welcome teacherId={teacherId} available={available} busy={list.creating} error={startError} onSend={startFromDraft} materials={presentationMode === 'formal'} onExcelOpen={onExcelOpen} onMaterialSaved={id => { if (id) { setConversationId(id); setConversationResolved(true); } }} />}
    </div>
  </div>;
}

export function AssistantWorkspace(props: Props) { return <AccountWorkspace key={props.teacherId} {...props} />; }
