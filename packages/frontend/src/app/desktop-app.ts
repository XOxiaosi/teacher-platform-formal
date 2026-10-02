type InstallPrompt = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};
type DesktopState = {
  installed: boolean; installAvailable: boolean; online: boolean;
  ready: boolean; updateAvailable: boolean; busy: boolean; message: string;
};

let state: DesktopState = {
  installed: window.matchMedia?.('(display-mode: standalone)').matches ?? false,
  installAvailable: false, online: navigator.onLine, ready: false,
  updateAvailable: false, busy: false, message: '',
};
let installPrompt: InstallPrompt | undefined;
let registration: ServiceWorkerRegistration | undefined;
let started = false;
const listeners = new Set<() => void>();
const update = (changes: Partial<DesktopState>) => {
  state = { ...state, ...changes }; listeners.forEach((listener) => listener());
};
export const getDesktopState = () => state;
export const subscribeDesktopState = (listener: () => void) => {
  listeners.add(listener); return () => { listeners.delete(listener); };
};

export function startDesktopApp() {
  if (started) return;
  started = true;
  window.addEventListener('online', () => update({ online: true }));
  window.addEventListener('offline', () => update({ online: false }));
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault(); installPrompt = event as InstallPrompt;
    update({ installAvailable: true });
  });
  window.addEventListener('appinstalled', () => {
    installPrompt = undefined;
    update({ installed: true, installAvailable: false, message: '已安装，可以从应用列表打开教师工作室。' });
  });
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker.register('/teacher-worker.js', { scope: '/', updateViaCache: 'none' }).then((result) => {
    registration = result;
    const hasUpdate = () => Boolean(result.waiting && navigator.serviceWorker.controller);
    update({ ready: true, updateAvailable: hasUpdate() });
    navigator.serviceWorker.addEventListener('controllerchange', () => update({ updateAvailable: hasUpdate() }));
    const watchInstallation = () => {
      const worker = result.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' || worker.state === 'activated') update({ updateAvailable: hasUpdate() });
      });
    };
    result.addEventListener('updatefound', watchInstallation);
    watchInstallation();
  }).catch(() => update({ message: '安装与更新暂不可用，请检查网络后重新打开。网页仍可继续使用。' }));
}

export async function installDesktopApp() {
  const prompt = installPrompt;
  if (!prompt || state.busy) return;
  installPrompt = undefined;
  update({ busy: true, installAvailable: false, message: '' });
  try {
    await prompt.prompt();
    const choice = await prompt.userChoice;
    update({ message: choice.outcome === 'accepted' ? '已提交安装请求，请等待设备完成安装。' : '已取消安装，你可以继续使用网页。' });
  } catch { update({ message: '未完成安装，请从浏览器菜单中的应用选项重试。' }); }
  finally { update({ busy: false }); }
}

export async function checkDesktopUpdate() {
  if (!registration || state.busy) return;
  if (!navigator.onLine) { update({ message: '当前网络未连接，暂时无法检查更新。' }); return; }
  update({ busy: true, message: '' });
  try {
    await registration.update();
    update({ updateAvailable: Boolean(registration.waiting), message: registration.waiting
      ? '新版本已准备好。保存其他窗口中的工作后，可以重新打开。'
      : registration.installing ? '正在下载更新，准备好后会显示更新按钮。' : '已检查更新，暂未发现待安装版本。' });
  } catch { update({ message: '未能检查更新，请检查网络后重试。' }); }
  finally { update({ busy: false }); }
}

export async function applyDesktopUpdate() {
  const worker = registration?.waiting;
  if (!worker || state.busy) return;
  update({ busy: true, message: '正在准备新版本…' });
  try {
    await new Promise<void>((resolve, reject) => {
      const changed = () => { clearTimeout(timeout); navigator.serviceWorker.removeEventListener('controllerchange', changed); resolve(); };
      const timeout = setTimeout(() => { navigator.serviceWorker.removeEventListener('controllerchange', changed); reject(new Error('update timeout')); }, 10_000);
      navigator.serviceWorker.addEventListener('controllerchange', changed);
      worker.postMessage({ type: 'APPLY_TEACHER_UPDATE' });
    });
    window.location.reload();
  } catch { update({ busy: false, message: '更新尚未完成，请关闭教师工作室的所有窗口后重新打开。' }); }
}
