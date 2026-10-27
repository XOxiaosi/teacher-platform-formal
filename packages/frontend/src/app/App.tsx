import { useEffect, useState } from 'react';
import { useAuth, TeacherProvider } from './teacher-context';
import { LoginPage } from './LoginPage';
import { RegisterPage } from './RegisterPage';
import { AcceptInvitationPage } from './AcceptInvitationPage';
import { ConnectedWorkspace } from '../connected/ConnectedWorkspace';
import './auth-shell.css';
import { DesktopNetworkNotice } from '../connected/DesktopAppSettings';
import { DeactivationResultPage } from './DeactivationResultPage';

export function App() { return <TeacherProvider><DesktopNetworkNotice /><AuthGate /></TeacherProvider>; }

function AuthGate() {
  const auth = useAuth();
  const [publicRoute, setPublicRoute] = useState(currentPublicRoute);
  useEffect(() => {
    const syncRoute = () => setPublicRoute(currentPublicRoute());
    window.addEventListener('popstate', syncRoute);
    window.addEventListener('hashchange', syncRoute);
    return () => { window.removeEventListener('popstate', syncRoute); window.removeEventListener('hashchange', syncRoute); };
  }, []);
  if (publicRoute === '/accept-invitation') {
    return <AcceptInvitationPage onAccepted={async () => { await auth.refresh(); window.history.replaceState(null, '', '/'); window.dispatchEvent(new PopStateEvent('popstate')); }} />;
  }
  if (publicRoute === '/deactivation-result') return <DeactivationResultPage />;
  if (auth.status === 'loading') return <main className="auth-shell auth-state" aria-live="polite"><p>正在恢复登录状态…</p></main>;
  if (publicRoute === '/register') {
    return <RegisterPage currentAccount={auth.status === 'authed' ? { displayName: auth.displayName ?? '当前账号', email: auth.email ?? '' } : undefined}
      onRegistered={async () => { await auth.refresh(); window.history.replaceState(null, '', '/#/agent'); window.dispatchEvent(new PopStateEvent('popstate')); }} />;
  }
  if (auth.status === 'anon') return <LoginPage error={auth.error} onRetry={auth.refresh} />;
  return <ConnectedWorkspace key={auth.teacherId} />;
}

function currentPublicRoute() {
  return window.location.pathname.replace(/\/$/, '');
}
