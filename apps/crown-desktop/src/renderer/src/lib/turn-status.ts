import type { TurnPhase } from "../../../shared/api";

export interface TurnPhaseState {
	phase: TurnPhase;
	modelId?: string;
	modelName?: string;
	toolName?: string;
}

export interface TurnStatusSnapshot {
	elapsedSeconds: number;
	stalled: boolean;
}

export const COUNTER_AFTER_SECONDS = 5;
export const STALL_AFTER_MS = 30_000;
const TICK_MS = 1000;

export function createInitialSnapshot(): TurnStatusSnapshot {
	return { elapsedSeconds: 0, stalled: false };
}

export function isStallablePhase(phase: TurnPhase): boolean {
	return (
		phase === "connecting" ||
		phase === "thinking" ||
		phase === "writing" ||
		phase === "tool"
	);
}

export function showElapsed(snapshot: TurnStatusSnapshot): boolean {
	return snapshot.elapsedSeconds >= COUNTER_AFTER_SECONDS;
}

/** Plain words for the current phase. Null means show no indicator. */
export function turnStatusText(
	phase: TurnPhaseState | null,
	snapshot: TurnStatusSnapshot,
): string | null {
	if (!phase) return null;
	if (phase.phase === "error") return null;
	const model = phase.modelId ?? phase.modelName ?? "the model";
	if (snapshot.stalled && isStallablePhase(phase.phase)) {
		return `No response yet from ${model}`;
	}
	switch (phase.phase) {
		case "connecting":
			return `Connecting to ${model}...`;
		case "thinking":
			return "Thinking...";
		case "writing":
			return "Writing...";
		case "tool":
			return `Running ${phase.toolName ?? "a tool"}...`;
		case "waiting_approval":
			return "Waiting for your approval...";
		case "done":
			return "Done";
		default:
			return null;
	}
}

export interface TurnStatusTrackerOptions {
	now?: () => number;
	tickMs?: number;
	stallAfterMs?: number;
}

/**
 * Counts elapsed seconds for a running turn and flags a stall after a stretch
 * with no engine events. The renderer hook and the tests share this clock.
 */
export class TurnStatusTracker {
	private readonly now: () => number;
	private readonly tickMs: number;
	private readonly stallAfterMs: number;
	private startedAt = 0;
	private lastActivityAt = 0;
	private timer: ReturnType<typeof setInterval> | null = null;

	constructor(
		private readonly onChange: (snapshot: TurnStatusSnapshot) => void,
		options: TurnStatusTrackerOptions = {},
	) {
		this.now = options.now ?? (() => Date.now());
		this.tickMs = options.tickMs ?? TICK_MS;
		this.stallAfterMs = options.stallAfterMs ?? STALL_AFTER_MS;
	}

	start(): void {
		const now = this.now();
		this.startedAt = now;
		this.lastActivityAt = now;
		this.emit();
		if (this.timer) clearInterval(this.timer);
		this.timer = setInterval(() => this.emit(), this.tickMs);
	}

	activity(): void {
		this.lastActivityAt = this.now();
		this.emit();
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	snapshot(): TurnStatusSnapshot {
		const now = this.now();
		return {
			elapsedSeconds: Math.max(0, Math.floor((now - this.startedAt) / 1000)),
			stalled: now - this.lastActivityAt >= this.stallAfterMs,
		};
	}

	private emit(): void {
		this.onChange(this.snapshot());
	}
}
