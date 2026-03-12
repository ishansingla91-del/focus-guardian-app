import {
  type CommandResult,
  type DashboardState,
  type EndSessionRequest,
  type SessionRecord,
  type StartSessionRequest,
  endFocusSession,
  fetchDashboardState,
  startFocusSession
} from "./storage";

type SessionListener = (state: DashboardState, remainingMs: number) => void;

export class FocusSessionController {
  private dashboard: DashboardState | null = null;
  private listeners: SessionListener[] = [];
  private ticker: number | null = null;
  private isHydrating = false;

  subscribe(listener: SessionListener): () => void {
    this.listeners.push(listener);

    if (this.dashboard) {
      listener(this.dashboard, this.getRemainingMs());
    }

    return () => {
      this.listeners = this.listeners.filter((entry) => entry !== listener);

      if (this.listeners.length === 0) {
        this.stopTicker();
      }
    };
  }

  async hydrate(): Promise<DashboardState> {
    if (this.isHydrating && this.dashboard) {
      return this.dashboard;
    }

    this.isHydrating = true;

    try {
      this.dashboard = await fetchDashboardState();
      this.emit();

      if (this.dashboard.session && this.dashboard.session.active) {
        this.ensureTicker();
      } else {
        this.stopTicker();
      }

      return this.dashboard;
    } finally {
      this.isHydrating = false;
    }
  }

  getDashboard(): DashboardState | null {
    return this.dashboard;
  }

  getRemainingMs(): number {
    const session = this.dashboard?.session;

    if (!session || !session.active) {
      return 0;
    }

    const remaining = session.endTs - Date.now();
    return remaining > 0 ? remaining : 0;
  }

  async start(request: StartSessionRequest): Promise<CommandResult<SessionRecord>> {
    const result = await startFocusSession(request);

    if (result.ok) {
      await this.hydrate();
    }

    return result;
  }

  async end(request: EndSessionRequest): Promise<CommandResult<SessionRecord>> {
    const result = await endFocusSession(request);

    if (result.ok) {
      await this.hydrate();
    }

    return result;
  }

  private emit(): void {
    if (!this.dashboard) return;

    const remaining = this.getRemainingMs();

    this.listeners.forEach((listener) => {
      listener(this.dashboard as DashboardState, remaining);
    });

    if (remaining <= 0 && this.dashboard.session && this.dashboard.session.active) {
      this.dashboard = {
        ...this.dashboard,
        session: {
          ...this.dashboard.session,
          active: false
        }
      };
      this.stopTicker();
    }
  }

  private ensureTicker(): void {
    if (this.ticker !== null) return;

    this.ticker = window.setInterval(() => {
      if (!this.dashboard || !this.dashboard.session || !this.dashboard.session.active) {
        this.stopTicker();
        return;
      }

      this.emit();
    }, 1000);
  }

  private stopTicker(): void {
    if (this.ticker === null) return;

    window.clearInterval(this.ticker);
    this.ticker = null;
  }
}