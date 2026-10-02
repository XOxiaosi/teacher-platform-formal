import { expect, it, vi } from 'vitest';

it('does not mistake first installation or an accepted prompt for completed installation, and detects a later update', async () => {
  const serviceWorker = Object.assign(new EventTarget(), { controller: null as object | null, register: vi.fn() });
  const firstWorker = Object.assign(new EventTarget(), { state: 'installing' });
  const registration = Object.assign(new EventTarget(), {
    waiting: null as EventTarget | null, installing: firstWorker as EventTarget | null,
    update: vi.fn(async () => {}),
  });
  serviceWorker.register.mockResolvedValue(registration);
  const originalWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  const originalSecure = Object.getOwnPropertyDescriptor(window, 'isSecureContext');
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: serviceWorker });
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  try {
    const app = await import('./desktop-app');
    app.startDesktopApp();
    await vi.waitFor(() => expect(app.getDesktopState().ready).toBe(true));
    registration.waiting = firstWorker; firstWorker.state = 'installed';
    firstWorker.dispatchEvent(new Event('statechange'));
    expect(app.getDesktopState().updateAvailable).toBe(false);
    registration.waiting = null; firstWorker.state = 'activated'; serviceWorker.controller = firstWorker;
    serviceWorker.dispatchEvent(new Event('controllerchange'));
    expect(app.getDesktopState().updateAvailable).toBe(false);

    const nextWorker = Object.assign(new EventTarget(), { state: 'installing' });
    registration.installing = nextWorker;
    registration.dispatchEvent(new Event('updatefound'));
    registration.waiting = nextWorker; nextWorker.state = 'installed';
    nextWorker.dispatchEvent(new Event('statechange'));
    expect(app.getDesktopState().updateAvailable).toBe(true);

    const prompt = vi.fn(async () => {});
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt, userChoice: Promise.resolve({ outcome: 'accepted' }),
    }));
    expect(app.getDesktopState().installAvailable).toBe(true);
    await app.installDesktopApp();
    expect(prompt).toHaveBeenCalledOnce();
    expect(app.getDesktopState().installed).toBe(false);
    expect(app.getDesktopState().message).toContain('等待设备完成安装');
    window.dispatchEvent(new Event('appinstalled'));
    expect(app.getDesktopState().installed).toBe(true);
    expect(app.getDesktopState().installAvailable).toBe(false);
    serviceWorker.register.mockClear();
    app.startDesktopApp();
    expect(serviceWorker.register).not.toHaveBeenCalled();
  } finally {
    if (originalWorker) Object.defineProperty(navigator, 'serviceWorker', originalWorker);
    else Reflect.deleteProperty(navigator, 'serviceWorker');
    if (originalSecure) Object.defineProperty(window, 'isSecureContext', originalSecure);
    else Reflect.deleteProperty(window, 'isSecureContext');
  }
});
