import { type DashboardState, fetchDashboardState } from "./storage";

type StateListener = (state: DashboardState) => void;
type WarningListener = (warning: string | null) => void;

export class WatchdogMonitor {
  private timer: number | null = null;
  private readonly pollMs: number;
  private readonly onState: StateListener;
  private readonly onWarning: WarningListener;
  private lastWarning: string | null = null;
  private isPolling = false;

  constructor(onState: StateListener, onWarning: WarningListener, pollMs: number = 6000) {
    this.onState = onState;
    this.onWarning = onWarning;
    this.pollMs = pollMs;
  }

  async start(): Promise<void> {
    if (this.timer !== null) return;

    await this.poll();

    this.timer = window.setInterval(() => {
      void this.poll();
    }, this.pollMs);
  }

  stop(): void {
    if (this.timer === null) return;

    window.clearInterval(this.timer);
    this.timer = null;
    this.isPolling = false;
  }

  private async poll(): Promise<void> {
    if (this.isPolling) return;
    this.isPolling = true;

    try {
      const state = await fetchDashboardState();

      if (!state) return;

      this.onState(state);

      const warning = state.watchdogWarning ?? null;
      if (warning !== this.lastWarning) {
        this.lastWarning = warning;
        this.onWarning(warning);
      }
    } catch (error) {
      console.error("Watchdog polling failed:", error);

      const fallbackWarning = "Unable to refresh watchdog state.";
      if (this.lastWarning !== fallbackWarning) {
        this.lastWarning = fallbackWarning;
        this.onWarning(fallbackWarning);
      }
    } finally {
      this.isPolling = false;
    }
  }
}
