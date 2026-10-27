import { FormEvent, useEffect, useState, type ReactNode } from 'react';
import { PreviewActions } from './PreviewApp';
import { usePreviewState } from './ui-state';
import { WorkspaceSupport } from './WorkspaceSupport';
import { WechatConnectionSettings } from './WechatConnectionSettings';
import './settings-configuration.css';
import './redesign-business.css';
import { commitAction } from './action-result';
import { exportDownloadZip, exportPrivacy, exportStatus } from '../privacy-export-client';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Building2, MessageCircle, Monitor, ShieldCheck, UserRound } from 'lucide-react';

type SettingsRoute = 'studio' | 'wechat' | 'privacy' | 'desktop' | 'account' | 'collaboration';

function settingsRoute(): SettingsRoute {
  const route = location.hash.replace(/^#\/?/, '').split('?')[0].split('/');
  return route[0] === 'settings' && ['wechat', 'privacy', 'desktop', 'account', 'collaboration'].includes(route[1]) ? route[1] as SettingsRoute : 'studio';
}

export function SettingsPage({ actions, wechatSettings, dataImport, accountDeactivation, connectedTeachingPreferences, connectedSupportFeedback, desktopSettings, accountProfile, collaborationSettings }: {
  actions: PreviewActions;
  modelSettings?: ReactNode;
  wechatSettings?: ReactNode;
  dataImport?: ReactNode;
  accountDeactivation?: ReactNode;
  connectedTeachingPreferences?: ReactNode;
  connectedSupportFeedback?: ReactNode;
  desktopSettings?: ReactNode;
  accountProfile?: ReactNode;
  collaborationSettings?: ReactNode;
}) {
  const [route, setRoute] = useState<SettingsRoute>(settingsRoute);
  useEffect(() => { const onHashChange = () => { if (/^#\/settings\/models(?:[?]|$)/.test(location.hash)) history.replaceState(null, '', '#/settings/studio'); setRoute(settingsRoute()); }; onHashChange(); addEventListener('hashchange', onHashChange); return () => removeEventListener('hashchange', onHashChange); }, []);
  const subtitles: Record<SettingsRoute, string> = { collaboration: '管理助教账号的资料访问范围与学生授权。', studio: '管理工作室名称、教学偏好与使用帮助。', wechat: '扫码连接微信 ChatBot，在私聊中继续教学工作。', privacy: '了解数据使用与服务边界。', desktop: '安装、更新并在设备间继续工作。', account: '管理账号资料中的显示姓名。' };
  const title = route === 'collaboration' ? '助教协作' : route === 'studio' ? '设置' : route === 'wechat' ? '微信连接' : route === 'desktop' ? '设备与应用' : route === 'account' ? '个人资料' : '数据与隐私';
  return <section className="page preview-page settings-configuration">
    <header className="page-header"><div><h1>{title}</h1><p>{subtitles[route]}</p></div><Button asChild variant="outline"><a href="#/today">返回工作台</a></Button></header>
    <div className="settings-layout"><SettingsNav route={route} /><div className="settings-content">
      {route === 'studio' && <div className="settings-stack"><StudioSettings actions={actions} /><WorkspaceSupport actions={actions} connectedTeachingPreferences={connectedTeachingPreferences} connectedSupportFeedback={connectedSupportFeedback} /></div>}
      {route === 'wechat' && (wechatSettings ?? <WechatConnectionSettings actions={actions} />)}
      {route === 'privacy' && <div className="settings-stack"><PrivacySettings actions={actions} />{dataImport}{accountDeactivation}</div>}
      {route === 'desktop' && (desktopSettings ?? <PreviewDesktopSettings />)}
      {route === 'collaboration' && (collaborationSettings ?? <p role="status">请在正式工作台管理助教协作。</p>)}
      {route === 'account' && (accountProfile ?? <PreviewAccountProfile />)}
    </div></div>
  </section>;
}

function PreviewDesktopSettings() {
  return <Card className="white-card settings-form"><CardContent><h2>设备与应用</h2><p role="status">独立预览不连接设备安装或更新服务。正式工作台提供设备管理入口。</p></CardContent></Card>;
}

function PreviewAccountProfile() {
  return <Card className="white-card settings-form"><CardContent><h2>账号资料</h2><p role="status">独立预览不连接真实账号资料。正式工作台提供个人资料入口。</p></CardContent></Card>;
}

function SettingsNav({ route }: { route: SettingsRoute }) {
  const links: Array<[SettingsRoute, string]> = [['account', '个人资料'], ['studio', '工作室'], ['wechat', '微信连接'], ['collaboration', '助教协作'], ['privacy', '数据与隐私'], ['desktop', '设备与应用']];
  const icons = { collaboration: UserRound, account: UserRound, studio: Building2, wechat: MessageCircle, privacy: ShieldCheck, desktop: Monitor };
  return <nav className="settings-nav" aria-label="设置分类">{links.map(([key, label]) => { const Icon = icons[key]; return <a key={key} className={route === key ? 'active' : ''} aria-current={route === key ? 'page' : undefined} href={`#/settings/${key}`}><Icon size={16} aria-hidden="true" /><span>{label}</span></a>; })}</nav>;
}

function StudioSettings({ actions }: { actions: PreviewActions }) {
  const [name, setName] = usePreviewState(actions, 'settings.studio.draft', actions.data.studioName); const [saved, setSaved] = useState(false);
  const dirty = name !== actions.data.studioName;
  const save = (event: FormEvent) => { event.preventDefault(); const next = name.trim(); if (!next || next === actions.data.studioName) { setName(actions.data.studioName); setSaved(false); return; } if (actions.savePreferences) return commitAction(actions, () => actions.savePreferences!({ studioName: next }), () => { setName(next); setSaved(true); actions.toast('工作室名称已更新'); }); actions.setData((old) => ({ ...old, studioName: next })); setName(next); setSaved(true); actions.toast('工作室名称已更新'); };
  return <Card className="white-card settings-form"><CardContent><form onSubmit={save}><h2>工作室名称</h2><label htmlFor="studio-name">显示名称<Input id="studio-name" value={name} onChange={(event) => { setName(event.target.value); setSaved(false); }} required /></label><div className="button-row"><Button type="button" variant="outline" onClick={() => { setName(actions.data.studioName); setSaved(false); }} disabled={!dirty}>取消</Button><Button disabled={!dirty}>保存设置</Button></div>{dirty && <p className="dirty-state" role="status">有未保存的更改。</p>}{saved && <p className="saved" role="status">设置已保存。</p>}</form></CardContent></Card>;
}

function PrivacySettings({ actions }: { actions: PreviewActions }) {
  const [state, setState] = useState<'idle' | 'running' | 'done' | 'failed'>('idle');
  const [message, setMessage] = useState('');
  const download = async () => {
    if (!actions.connected) { setState('done'); setMessage('演示环境未导出数据，也不会请求真实隐私接口。'); return; }
    setState('running'); setMessage('正在准备可读数据包…');
    try {
      const { jobId } = await exportPrivacy({ format: 'readable' });
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const status = await exportStatus(jobId);
        if (status.status === 'failed') throw new Error(status.error || '导出失败');
        if (status.status === 'succeeded') {
          const result = await exportDownloadZip(jobId);
          const url = URL.createObjectURL(result.blob);
          const anchor = document.createElement('a'); anchor.href = url; anchor.download = result.filename || 'teacher-data-readable.zip'; anchor.click();
          setTimeout(() => URL.revokeObjectURL(url), 0);
          setState('done'); setMessage('可读数据包已下载。'); return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new Error('导出等待超时，请稍后重试');
    } catch (error) { setState('failed'); setMessage(error instanceof Error ? error.message : '导出失败，请稍后重试'); }
  };
  return <Card className="white-card settings-form"><CardContent><h2>数据操作</h2><p>可下载当前账号的教师记录和媒体原件。下载包只提供给当前登录账号，完成后服务端清理一次性产物。</p>{!actions.connected && <p className="settings-helper">当前为预览演示：按钮不会导出数据，也不会访问真实隐私接口。</p>}<div className="button-row"><Button type="button" onClick={download} disabled={state === 'running'}>{state === 'running' ? '准备中…' : actions.connected ? '下载可读数据包' : '演示下载可读数据包'}</Button></div>{message && <p className={state === 'failed' ? 'error' : 'saved'} role="status">{message}</p>}</CardContent></Card>;
}
