import { useState, useSyncExternalStore } from 'react';
import { applyDesktopUpdate, checkDesktopUpdate, getDesktopState, installDesktopApp, subscribeDesktopState } from '../app/desktop-app';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export function DesktopAppSettings() {
  const state = useSyncExternalStore(subscribeDesktopState, getDesktopState);
  const [saved, setSaved] = useState(false);
  return <div className="settings-stack">
    <Card className="white-card settings-form desktop-settings-card"><CardContent>
      <h2>在电脑上打开</h2>
      {state.installed ? <p role="status">当前已在应用窗口中使用。</p> : state.installAvailable
        ? <Button onClick={() => void installDesktopApp()} disabled={state.busy}>安装教师工作室</Button>
        : <p>在 Edge 或 Chrome 菜单中选择“安装应用”，即可从桌面打开；也可继续使用网页。</p>}
      <p className="desktop-settings-note">关闭窗口不会退出账号；卸载不会删除账号中的教学资料。</p>
    </CardContent></Card>
    <Card className="white-card settings-form desktop-settings-card"><CardContent>
      <div className="desktop-settings-heading"><h2>更新与网络</h2><span className="desktop-network-state" data-online={state.online}>{state.online ? '网络已连接' : '网络未连接'}</span></div>
      {!state.online && <p>请保留未提交的内容，恢复网络后先核对保存结果。</p>}
      <div className="desktop-update-heading"><p>{state.updateAvailable ? '有新版本可用' : '重新打开时加载最新页面'}</p>{state.ready && <Button variant="outline" size="sm" onClick={() => void checkDesktopUpdate()} disabled={state.busy || !state.online}>检查更新</Button>}</div>
      {state.updateAvailable && <div className="desktop-update-actions">
        <label className="desktop-saved-check"><input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} /> 我已保存正在编辑的内容</label>
        <Button className="desktop-update-button" onClick={() => void applyDesktopUpdate()} disabled={!saved || state.busy || !state.online}>更新并重新打开</Button>
      </div>}
      {state.message && <p role="status">{state.message}</p>}
    </CardContent></Card>
  </div>;
}

export function DesktopNetworkNotice() {
  const state = useSyncExternalStore(subscribeDesktopState, getDesktopState);
  return state.online ? null : <div className="connected-error" role="status">网络已断开。请保留尚未提交的内容；恢复连接后先核对已保存的操作。</div>;
}
