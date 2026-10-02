import { useState, useSyncExternalStore } from 'react';
import { applyDesktopUpdate, checkDesktopUpdate, getDesktopState, installDesktopApp, subscribeDesktopState } from '../app/desktop-app';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export function DesktopAppSettings() {
  const state = useSyncExternalStore(subscribeDesktopState, getDesktopState);
  const [saved, setSaved] = useState(false);
  return <div className="settings-stack">
    <Card className="white-card settings-form"><CardContent>
      <h2>在设备上打开工作室</h2>
      <p>安装后可从桌面或应用列表直接打开。使用同一个账号，学生、课表和已保存的工作与网页保持一致。</p>
      {state.installed ? <p role="status">当前已在应用窗口中使用。</p> : state.installAvailable
        ? <Button onClick={() => void installDesktopApp()} disabled={state.busy}>安装教师工作室</Button>
        : <p>在电脑上使用 Edge 或 Chrome 打开工作室，通过地址栏的安装图标或浏览器菜单中的“安装应用”添加。手机可在浏览器菜单中选择“添加到主屏幕”。未显示安装选项时，可以继续使用网页。</p>}
      <p>退出账号请使用工作室的“退出登录”；关闭窗口不会自动退出。可从设备的应用管理中卸载，卸载不会删除账号中的教学资料。</p>
    </CardContent></Card>
    <Card className="white-card settings-form"><CardContent>
      <h2>更新与网络</h2>
      <p>{state.online ? '当前设备网络已连接，保存结果以页面回执为准。' : '当前网络未连接。请保留未提交的内容，恢复网络后先核对保存结果。'}</p>
      <p>联网后重新打开会加载最新页面。更新前请先保存正在编辑的内容；已经保存的教学资料不受应用更新影响。</p>
      {state.ready && <Button variant="outline" onClick={() => void checkDesktopUpdate()} disabled={state.busy || !state.online}>检查更新</Button>}
      {state.updateAvailable && <div className="settings-stack">
        <p>有新版本可以使用。</p>
        <label><input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} /> 我已保存当前窗口中正在编辑的内容</label>
        <Button onClick={() => void applyDesktopUpdate()} disabled={!saved || state.busy || !state.online}>更新并重新打开</Button>
      </div>}
      {state.message && <p role="status">{state.message}</p>}
    </CardContent></Card>
  </div>;
}

export function DesktopNetworkNotice() {
  const state = useSyncExternalStore(subscribeDesktopState, getDesktopState);
  return state.online ? null : <div className="connected-error" role="status">网络已断开。请保留尚未提交的内容；恢复连接后先核对已保存的操作。</div>;
}
