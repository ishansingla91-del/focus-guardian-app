import { invoke } from "@tauri-apps/api/core";

export type Severity = "info" | "warning" | "critical";

export interface SessionRecord {
  id: string;
  goal: string;
  source: string;
  startTs: number;
  endTs: number;
  durationMinutes: number;
  active: boolean;
  endedAt?: number;
  completed?: boolean;
}

export interface ViolationRecord {
  id: string;
  timestamp: number;
  reason: string;
  severity: Severity;
  details: Record<string, unknown>;
}

export interface GuardianConfigSummary {
  adminPinConfigured: boolean;
  heartbeatTimeoutSeconds: number;
  autoRestore: boolean;
}

export interface DashboardState {
  session: SessionRecord | null;
  history: SessionRecord[];
  violations: ViolationRecord[];
  extensionOnline: boolean;
  extensionLastSeen: number | null;
  watchdogWarning: string | null;
  config: GuardianConfigSummary;
}

export interface StartSessionRequest {
  durationMinutes: number;
  goal: string;
  pin: string;
}

export interface EndSessionRequest {
  pin: string;
  reason?: string;
}

export interface PinRequest {
  pin: string;
}

export interface CommandResult<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

function safeString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function safeNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function safeBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function normalizeSessionRecord(value: unknown): SessionRecord | null {
  if (!value || typeof value !== "object") return null;

  const record = value as Record<string, unknown>;

  return {
    id: safeString(record.id),
    goal: safeString(record.goal),
    source: safeString(record.source),
    startTs: safeNumber(record.startTs),
    endTs: safeNumber(record.endTs),
    durationMinutes: safeNumber(record.durationMinutes),
    active: safeBoolean(record.active),
    endedAt:
      typeof record.endedAt === "number" && Number.isFinite(record.endedAt)
        ? record.endedAt
        : undefined,
    completed:
      typeof record.completed === "boolean"
        ? record.completed
        : undefined
  };
}

function normalizeViolationRecord(value: unknown): ViolationRecord | null {
  if (!value || typeof value !== "object") return null;

  const record = value as Record<string, unknown>;
  const severityValue = safeString(record.severity) as Severity;

  return {
    id: safeString(record.id),
    timestamp: safeNumber(record.timestamp),
    reason: safeString(record.reason),
    severity:
      severityValue === "info" || severityValue === "warning" || severityValue === "critical"
        ? severityValue
        : "warning",
    details:
      record.details && typeof record.details === "object"
        ? (record.details as Record<string, unknown>)
        : {}
  };
}

function normalizeDashboardState(value: unknown): DashboardState {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};

  const rawHistory = Array.isArray(raw.history) ? raw.history : [];
  const rawViolations = Array.isArray(raw.violations) ? raw.violations : [];
  const rawConfig =
    raw.config && typeof raw.config === "object"
      ? (raw.config as Record<string, unknown>)
      : {};

  return {
    session: normalizeSessionRecord(raw.session),
    history: rawHistory
      .map((item) => normalizeSessionRecord(item))
      .filter((item): item is SessionRecord => item !== null),
    violations: rawViolations
      .map((item) => normalizeViolationRecord(item))
      .filter((item): item is ViolationRecord => item !== null),
    extensionOnline: safeBoolean(raw.extensionOnline),
    extensionLastSeen:
      typeof raw.extensionLastSeen === "number" && Number.isFinite(raw.extensionLastSeen)
        ? raw.extensionLastSeen
        : null,
    watchdogWarning:
      typeof raw.watchdogWarning === "string" ? raw.watchdogWarning : null,
    config: {
      adminPinConfigured: safeBoolean(rawConfig.adminPinConfigured),
      heartbeatTimeoutSeconds: safeNumber(rawConfig.heartbeatTimeoutSeconds),
      autoRestore: safeBoolean(rawConfig.autoRestore)
    }
  };
}

function normalizeCommandResult<T>(value: unknown): CommandResult<T> {
  if (!value || typeof value !== "object") {
    return {
      ok: false,
      error: "Invalid response from backend."
    };
  }

  const raw = value as Record<string, unknown>;

  return {
    ok: safeBoolean(raw.ok),
    data: raw.data as T | undefined,
    error: typeof raw.error === "string" ? raw.error : undefined
  };
}

export async function fetchDashboardState(): Promise<DashboardState> {
  try {
    const result = await invoke<unknown>("dashboard_state");
    return normalizeDashboardState(result);
  } catch (error) {
    console.error("dashboard_state failed:", error);

    return {
      session: null,
      history: [],
      violations: [],
      extensionOnline: false,
      extensionLastSeen: null,
      watchdogWarning: "Unable to fetch dashboard state.",
      config: {
        adminPinConfigured: false,
        heartbeatTimeoutSeconds: 0,
        autoRestore: false
      }
    };
  }
}

export async function startFocusSession(
  request: StartSessionRequest
): Promise<CommandResult<SessionRecord>> {
  try {
    const result = await invoke<unknown>("start_focus_session", { request });
    return normalizeCommandResult<SessionRecord>(result);
  } catch (error) {
    console.error("start_focus_session failed:", error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to start session."
    };
  }
}

export async function endFocusSession(
  request: EndSessionRequest
): Promise<CommandResult<SessionRecord>> {
  try {
    const result = await invoke<unknown>("end_focus_session", { request });
    return normalizeCommandResult<SessionRecord>(result);
  } catch (error) {
    console.error("end_focus_session failed:", error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to end session."
    };
  }
}

export async function verifyAdminPin(
  request: PinRequest
): Promise<CommandResult<boolean>> {
  try {
    const result = await invoke<unknown>("verify_admin_pin", { request });
    return normalizeCommandResult<boolean>(result);
  } catch (error) {
    console.error("verify_admin_pin failed:", error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to verify PIN."
    };
  }
}

export async function requestAppClose(
  request: PinRequest
): Promise<CommandResult<boolean>> {
  try {
    const result = await invoke<unknown>("can_close_app", { request });
    return normalizeCommandResult<boolean>(result);
  } catch (error) {
    console.error("can_close_app failed:", error);
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Failed to verify app close."
    };
  }
}
