import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { FocusSessionController } from "./focus-session";
import { type DashboardState, requestAppClose } from "./storage";
import { WatchdogMonitor } from "./watchdog";

function requireElement<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector(selector);
  if (!element) {
    throw new Error(`Missing required element: ${selector}`);
  }
  return element as T;
}

function formatRemaining(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600)
    .toString()
    .padStart(2, "0");
  const minutes = Math.floor((totalSeconds % 3600) / 60)
    .toString()
    .padStart(2, "0");
  const seconds = Math.floor(totalSeconds % 60)
    .toString()
    .padStart(2, "0");

  return `${hours}:${minutes}:${seconds}`;
}

function formatDate(ts: number | null | undefined): string {
  if (!ts) return "--";
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return "--";
  return date.toLocaleString();
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export class GuardianApp {
  private readonly appWindow = getCurrentWindow();
  private readonly focus = new FocusSessionController();
  private readonly watchdog = new WatchdogMonitor(
    (state: DashboardState) => this.renderState(state),
    (warning: string | null) => this.renderWatchdogWarning(warning)
  );

  private readonly startForm = requireElement<HTMLFormElement>("#startSessionForm");
  private readonly endForm = requireElement<HTMLFormElement>("#endSessionForm");
  private readonly durationInput = requireElement<HTMLInputElement>("#durationMinutes");
  private readonly goalInput = requireElement<HTMLInputElement>("#studyGoal");
  private readonly startPinInput = requireElement<HTMLInputElement>("#startPin");
  private readonly endPinInput = requireElement<HTMLInputElement>("#endSessionPin");
  private readonly statusText = requireElement<HTMLElement>("#statusText");
  private readonly timerText = requireElement<HTMLElement>("#timerText");
  private readonly goalText = requireElement<HTMLElement>("#goalText");
  private readonly windowText = requireElement<HTMLElement>("#windowText");
  private readonly extensionStatusText = requireElement<HTMLElement>("#extensionStatusText");
  private readonly sessionBadge = requireElement<HTMLElement>("#sessionBadge");
  private readonly violationsList = requireElement<HTMLElement>("#violationList");
  private readonly historyList = requireElement<HTMLElement>("#historyList");
  private readonly watchdogOverlay = requireElement<HTMLElement>("#watchdogOverlay");
  private readonly watchdogMessage = requireElement<HTMLElement>("#watchdogMessage");
  private readonly closeOverlay = requireElement<HTMLElement>("#closeOverlay");
  private readonly closePinInput = requireElement<HTMLInputElement>("#closePin");
  private readonly closeOverlayStatus = requireElement<HTMLElement>("#closeOverlayStatus");
  private readonly closeConfirmButton = requireElement<HTMLButtonElement>("#confirmCloseButton");
  private readonly closeCancelButton = requireElement<HTMLButtonElement>("#cancelCloseButton");
  private readonly refreshButton = requireElement<HTMLButtonElement>("#refreshButton");

  private backendUnlisten: Array<() => void | Promise<void>> = [];
  private isBusyStarting = false;
  private isBusyEnding = false;
  private isBusyClosing = false;
  private isInitialized = false;
  private closeProtectionAttached = false;

  async init(): Promise<void> {
    if (this.isInitialized) return;
    this.isInitialized = true;

    try {
      this.bindEvents();

      await this.focus.hydrate();

      this.focus.subscribe((state: DashboardState, remainingMs: number) => {
        this.renderState(state, remainingMs);
      });

      const initialState = this.focus.getDashboard();
      if (initialState) {
        this.renderState(initialState, this.focus.getRemainingMs());
      }

      await this.watchdog.start();
      await this.attachCloseProtection();
      await this.attachBackendEvents();

      this.setStatus("Ready.");
    } catch (error) {
      console.error("Guardian app init failed:", error);
      this.setStatus("Initialization failed.");
    }
  }

  private bindEvents(): void {
    this.startForm.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.handleStartSession();
    });

    this.endForm.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.handleEndSession();
    });

    this.refreshButton.addEventListener("click", () => {
      void this.handleRefresh();
    });

    this.closeConfirmButton.addEventListener("click", () => {
      void this.handleAuthorizedClose();
    });

    this.closeCancelButton.addEventListener("click", () => {
      this.hideCloseOverlay();
    });

    this.closePinInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void this.handleAuthorizedClose();
      }
    });
  }

  private async handleRefresh(): Promise<void> {
    this.refreshButton.disabled = true;
    this.setStatus("Refreshing state...");

    try {
      await this.focus.hydrate();
      const state = this.focus.getDashboard();
      if (state) {
        this.renderState(state, this.focus.getRemainingMs());
      }
      this.setStatus("State refreshed.");
    } catch (error) {
      console.error("Refresh failed:", error);
      this.setStatus("Unable to refresh state.");
    } finally {
      this.refreshButton.disabled = false;
    }
  }

  private async attachCloseProtection(): Promise<void> {
    if (this.closeProtectionAttached) return;
    this.closeProtectionAttached = true;

    await this.appWindow.onCloseRequested((event) => {
      const state = this.focus.getDashboard();

      if (!state || !state.session || !state.session.active) {
        return;
      }

      event.preventDefault();
      this.showCloseOverlay(
        "Active focus session detected. Enter admin PIN to end session and close the app."
      );
    });
  }

  private async attachBackendEvents(): Promise<void> {
    const unlistenWarning = await listen<{ message: string }>(
      "focus://watchdog-warning",
      (event) => {
        this.renderWatchdogWarning(event.payload.message);
      }
    );

    const unlistenClear = await listen("focus://watchdog-clear", () => {
      this.renderWatchdogWarning(null);
    });

    this.backendUnlisten.push(unlistenWarning, unlistenClear);
  }

  private async handleStartSession(): Promise<void> {
    if (this.isBusyStarting) return;

    const currentState = this.focus.getDashboard();
    if (currentState && currentState.session && currentState.session.active) {
      this.setStatus("A focus session is already active.");
      return;
    }

    const durationMinutes = Number(this.durationInput.value);
    const goal = this.goalInput.value.trim();
    const pin = this.startPinInput.value.trim();

    if (!Number.isFinite(durationMinutes) || durationMinutes < 1) {
      this.setStatus("Enter a valid duration in minutes.");
      this.durationInput.focus();
      return;
    }

    if (!goal) {
      this.setStatus("Enter a study goal before starting.");
      this.goalInput.focus();
      return;
    }

    if (!pin) {
      this.setStatus("Admin PIN is required to start a session.");
      this.startPinInput.focus();
      return;
    }

    this.isBusyStarting = true;
    this.toggleStartControls(true);
    this.setStatus("Starting session...");

    try {
      const result = await this.focus.start({
        durationMinutes,
        goal,
        pin
      });

      if (!result.ok) {
        this.setStatus(result.error || "Unable to start focus session.");
        return;
      }

      this.startPinInput.value = "";
      const state = this.focus.getDashboard();
      if (state) {
        this.renderState(state, this.focus.getRemainingMs());
      }
      this.setStatus("Focus session started.");
    } catch (error) {
      console.error("Failed to start session:", error);
      this.setStatus("Unable to start focus session.");
    } finally {
      this.isBusyStarting = false;
      const state = this.focus.getDashboard();
      const active = !!(state && state.session && state.session.active);
      this.toggleStartControls(active);
    }
  }

  private async handleEndSession(): Promise<void> {
    if (this.isBusyEnding) return;

    const currentState = this.focus.getDashboard();
    if (!currentState || !currentState.session || !currentState.session.active) {
      this.setStatus("No active session to end.");
      return;
    }

    const pin = this.endPinInput.value.trim();
    if (!pin) {
      this.setStatus("Admin PIN is required to end a session.");
      this.endPinInput.focus();
      return;
    }

    this.isBusyEnding = true;
    this.toggleEndControls(true);
    this.setStatus("Ending session...");

    try {
      const result = await this.focus.end({
        pin,
        reason: "manual_exit"
      });

      if (!result.ok) {
        this.setStatus(result.error || "Unable to end session.");
        this.endPinInput.value = "";
        return;
      }

      this.endPinInput.value = "";
      this.hideCloseOverlay();

      const state = this.focus.getDashboard();
      if (state) {
        this.renderState(state, this.focus.getRemainingMs());
      }

      this.setStatus("Session ended.");
    } catch (error) {
      console.error("Failed to end session:", error);
      this.setStatus("Unable to end session.");
    } finally {
      this.isBusyEnding = false;
      const state = this.focus.getDashboard();
      const active = !!(state && state.session && state.session.active);
      this.toggleEndControls(!active);
    }
  }

  private async handleAuthorizedClose(): Promise<void> {
    if (this.isBusyClosing) return;

    const pin = this.closePinInput.value.trim();
    if (!pin) {
      this.closeOverlayStatus.textContent = "Admin PIN is required.";
      this.closePinInput.focus();
      return;
    }

    this.isBusyClosing = true;
    this.closeConfirmButton.disabled = true;
    this.closeCancelButton.disabled = true;
    this.closeOverlayStatus.textContent = "Verifying...";

    try {
      const result = await requestAppClose({ pin });

      if (!result.ok || !result.data) {
        this.closeOverlayStatus.textContent = result.error || "PIN verification failed.";
        this.closePinInput.value = "";
        this.closePinInput.focus();
        return;
      }

      this.closeOverlayStatus.textContent = "Closing application...";
      await this.dispose();
      await this.appWindow.destroy();
    } catch (error) {
      console.error("Authorized close failed:", error);
      this.closeOverlayStatus.textContent = "Unable to close application.";
    } finally {
      this.isBusyClosing = false;
      this.closeConfirmButton.disabled = false;
      this.closeCancelButton.disabled = false;
    }
  }

  private showCloseOverlay(message: string): void {
    this.closeOverlay.classList.remove("hidden");
    this.closeOverlayStatus.textContent = message;
    this.closePinInput.value = "";
    this.closePinInput.focus();
  }

  private hideCloseOverlay(): void {
    this.closeOverlay.classList.add("hidden");
    this.closePinInput.value = "";
    this.closeOverlayStatus.textContent = "";
  }

  private renderWatchdogWarning(warning: string | null): void {
    if (!warning) {
      this.watchdogOverlay.classList.add("hidden");
      this.watchdogMessage.textContent = "";
      return;
    }

    this.watchdogOverlay.classList.remove("hidden");
    this.watchdogMessage.textContent = warning;
  }

  private renderState(state: DashboardState | null | undefined, forcedRemaining?: number): void {
    if (!state) return;

    const remaining =
      typeof forcedRemaining === "number" ? forcedRemaining : this.focus.getRemainingMs();

    const session = state.session;
    const sessionActive = !!(session && session.active);

    this.sessionBadge.textContent = sessionActive ? "Active" : "Idle";
    this.sessionBadge.dataset.mode = sessionActive ? "active" : "idle";

    this.goalText.textContent = session && session.goal ? session.goal : "--";
    this.timerText.textContent = formatRemaining(remaining);

    if (sessionActive && session) {
      this.windowText.textContent = `${formatDate(session.startTs)} → ${formatDate(session.endTs)}`;
    } else {
      this.windowText.textContent = "--";
    }

    this.extensionStatusText.textContent = state.extensionOnline
      ? `Connected (${formatDate(state.extensionLastSeen)})`
      : "Disconnected";

    this.toggleStartControls(sessionActive || this.isBusyStarting);
    this.toggleEndControls(!sessionActive || this.isBusyEnding);

    this.renderViolations(state);
    this.renderHistory(state);
  }

  private renderViolations(state: DashboardState): void {
    const violations = Array.isArray(state.violations) ? state.violations.slice(0, 25) : [];

    if (violations.length === 0) {
      this.violationsList.innerHTML = "<li>No violations logged.</li>";
      return;
    }

    this.violationsList.innerHTML = violations
      .map((entry) => {
        const severity = escapeHtml(String(entry.severity || "").toUpperCase());
        const reason = escapeHtml(String(entry.reason || ""));
        const time = escapeHtml(formatDate(entry.timestamp));
        return `<li><strong>${severity}</strong> ${reason} <span>${time}</span></li>`;
      })
      .join("");
  }

  private renderHistory(state: DashboardState): void {
    const history = Array.isArray(state.history) ? state.history.slice(0, 15) : [];

    if (history.length === 0) {
      this.historyList.innerHTML = "<li>No completed sessions yet.</li>";
      return;
    }

    this.historyList.innerHTML = history
      .map((entry) => {
        const goal = escapeHtml(String(entry.goal || "Untitled session"));
        const range = escapeHtml(`${formatDate(entry.startTs)} → ${formatDate(entry.endTs)}`);
        return `<li>${goal} <span>${range}</span></li>`;
      })
      .join("");
  }

  private toggleStartControls(disabled: boolean): void {
    this.durationInput.disabled = disabled;
    this.goalInput.disabled = disabled;
    this.startPinInput.disabled = disabled;

    const submitButton = this.startForm.querySelector('button[type="submit"]') as
      | HTMLButtonElement
      | null;

    if (submitButton) {
      submitButton.disabled = disabled;
    }
  }

  private toggleEndControls(disabled: boolean): void {
    this.endPinInput.disabled = disabled;

    const submitButton = this.endForm.querySelector('button[type="submit"]') as
      | HTMLButtonElement
      | null;

    if (submitButton) {
      submitButton.disabled = disabled;
    }
  }

  private async dispose(): Promise<void> {
    for (const unlisten of this.backendUnlisten) {
      try {
        await unlisten();
      } catch (error) {
        console.warn("Failed to remove backend listener:", error);
      }
    }
    this.backendUnlisten = [];
  }

  private setStatus(message: string): void {
    this.statusText.textContent = message;
  }
}