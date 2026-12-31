import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn";
import {
	createInitialSnapshot,
	isStallablePhase,
	showElapsed,
	type TurnPhaseState,
	type TurnStatusSnapshot,
	TurnStatusTracker,
	turnStatusText,
} from "../lib/turn-status";
import { Button } from "./ui/button";

interface TurnStatusProps {
	running: boolean;
	state: TurnPhaseState | null;
	activityTick: number;
	onStop: () => void;
}

function useTurnStatus(
	running: boolean,
	activityTick: number,
	phase: TurnPhaseState | null,
): TurnStatusSnapshot {
	const [snapshot, setSnapshot] = useState<TurnStatusSnapshot>(
		createInitialSnapshot,
	);
	const trackerRef = useRef<TurnStatusTracker | null>(null);

	useEffect(() => {
		if (!running) {
			trackerRef.current?.stop();
			trackerRef.current = null;
			setSnapshot(createInitialSnapshot());
			return;
		}
		const tracker = new TurnStatusTracker(setSnapshot);
		trackerRef.current = tracker;
		tracker.start();
		return () => {
			tracker.stop();
			trackerRef.current = null;
		};
	}, [running]);

	// Every new engine event resets the stall clock.
	// biome-ignore lint/correctness/useExhaustiveDependencies: these values are the activity signal
	useEffect(() => {
		trackerRef.current?.activity();
	}, [activityTick, phase?.phase]);

	return snapshot;
}

export function TurnStatus({
	running,
	state,
	activityTick,
	onStop,
}: TurnStatusProps) {
	const snapshot = useTurnStatus(running, activityTick, state);

	if (!running || !state) return null;
	const text = turnStatusText(state, snapshot);
	if (!text) return null;
	const stalled = snapshot.stalled && isStallablePhase(state.phase);

	return (
		<div
			className="flex min-h-5 flex-wrap items-center gap-2 text-[13px] text-muted-foreground"
			aria-live="polite"
		>
			<span
				className={cn("flex items-center gap-2", stalled && "text-foreground")}
			>
				{!stalled ? (
					<span
						className="size-1.5 rounded-full bg-primary motion-safe:animate-pulse"
						aria-hidden
					/>
				) : null}
				<span>{text}</span>
			</span>
			{showElapsed(snapshot) ? (
				<span className="tabular-nums">{snapshot.elapsedSeconds}s</span>
			) : null}
			{stalled ? (
				<Button
					size="sm"
					className="h-5 px-2 text-[12px] font-semibold"
					onClick={onStop}
				>
					Stop
				</Button>
			) : null}
		</div>
	);
}
