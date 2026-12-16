interface AppWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  webContents: { send(channel: string): void };
}

/** Native entry points reuse the existing window and wait for its settings listener. */
export class WindowActions {
  private readyWindow: AppWindow | null = null;
  private pendingSettings = false;

  constructor(
    private readonly host: {
      getWindow(): AppWindow | null;
      canShow(): boolean;
      showApplication(): void;
    },
  ) {}

  show = (): void => {
    const window = this.host.getWindow();
    if (!this.host.canShow() || !window || window.isDestroyed()) return;
    this.host.showApplication();
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };

  openSettings = (): void => {
    const window = this.host.getWindow();
    if (!this.host.canShow() || !window || window.isDestroyed()) return;
    this.pendingSettings = true;
    this.show();
    this.flushSettings();
  };

  rendererLoading(window: AppWindow): void {
    if (this.readyWindow === window) this.readyWindow = null;
  }

  rendererReady(window: AppWindow): void {
    if (window !== this.host.getWindow() || window.isDestroyed()) return;
    this.readyWindow = window;
    this.flushSettings();
  }

  private flushSettings(): void {
    const window = this.host.getWindow();
    if (
      !this.host.canShow() ||
      !this.pendingSettings ||
      !window ||
      window !== this.readyWindow ||
      window.isDestroyed()
    )
      return;
    this.pendingSettings = false;
    window.webContents.send("selfme:open-settings");
  }
}
