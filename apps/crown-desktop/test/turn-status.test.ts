import { describe, expect, jest, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TurnStatus } from "../src/renderer/src/components/TurnStatus";
import {
	COUNTER_AFTER_SECONDS,
	createInitialSnapshot,
	STALL_AFTER_MS,
	showElapsed,
	TurnStatusTracker,
	turnStatusText,
} from "../src/renderer/src/lib/turn-status";

describe("turn phase text", () => {
	test("maps each phase to plain words", () => {
		const ready = createInitialSnapshot();
		const model = { modelId: "gemini-4-hydrogen" };
		expect(turnStatusText({ phase: "connecting", ...model }, ready)).toBe(
			"Connecting to gemini-4-hydrogen...",
		);
		expect(turnStatusText({ phase: "thinking", ...model }, ready)).toBe(
			"Thinking...",
		);
		expect(turnStatusText({ phase: "writing", ...model }, ready)).toBe(
			"Writing...",
		);
		expect(
			turnStatusText(
				{ phase: "tool", ...model, toolName: "read_files" },
				ready,
			),
		).toBe("Running read_files...");
		expect(turnStatusText({ phase: "waiting_approval", ...model }, ready)).toBe(
			"Waiting for your approval...",
		);
		expect(turnStatusText({ phase: "done", ...model }, ready)).toBe("Done");
		expect(turnStatusText({ phase: "error", ...model }, ready)).toBeNull();
		expect(turnStatusText(null, ready)).toBeNull();
	});

	test("switches to the stalled message after no events", () => {
		expect(
			turnStatusText(
				{ phase: "connecting", modelId: "gemini-4-hydrogen" },
				{ elapsedSeconds: 30, stalled: true },
			),
		).toBe("No response yet from gemini-4-hydrogen");
	});
});

describe("turn status clock", () => {
	test("shows an elapsed counter after 5 s and stalls after 30 s with fake timers", () => {
		jest.useFakeTimers();
		try {
			let latest = createInitialSnapshot();
			const tracker = new TurnStatusTracker((snapshot) => {
				latest = snapshot;
			});
			tracker.start();
			expect(
				turnStatusText(
					{ phase: "connecting", modelId: "gemini-4-hydrogen" },
					latest,
				),
			).toBe("Connecting to gemini-4-hydrogen...");

			jest.advanceTimersByTime(4_000);
			expect(latest.elapsedSeconds).toBe(4);
			expect(showElapsed(latest)).toBe(false);
			expect(latest.stalled).toBe(false);

			jest.advanceTimersByTime(1_000);
			expect(latest.elapsedSeconds).toBe(COUNTER_AFTER_SECONDS);
			expect(showElapsed(latest)).toBe(true);
			expect(latest.stalled).toBe(false);

			jest.advanceTimersByTime(STALL_AFTER_MS - 5_000);
			expect(latest.stalled).toBe(true);
			expect(
				turnStatusText(
					{ phase: "connecting", modelId: "gemini-4-hydrogen" },
					latest,
				),
			).toBe("No response yet from gemini-4-hydrogen");

			// A new engine event clears the stall state.
			tracker.activity();
			expect(latest.stalled).toBe(false);
			tracker.stop();
		} finally {
			jest.useRealTimers();
		}
	});
});

describe("TurnStatus rendering", () => {
	test("shows the connecting text from the first render", () => {
		const html = renderToStaticMarkup(
			React.createElement(TurnStatus, {
				running: true,
				state: { phase: "connecting", modelId: "gemini-4-hydrogen" },
				activityTick: 0,
				onStop: () => undefined,
			}),
		);
		expect(html).toContain("Connecting to gemini-4-hydrogen...");
		expect(html).toContain('aria-live="polite"');
	});

	test("Stop and error clear the indicator", () => {
		const stopped = renderToStaticMarkup(
			React.createElement(TurnStatus, {
				running: false,
				state: { phase: "connecting", modelId: "gemini-4-hydrogen" },
				activityTick: 0,
				onStop: () => undefined,
			}),
		);
		expect(stopped).toBe("");
		const failed = renderToStaticMarkup(
			React.createElement(TurnStatus, {
				running: true,
				state: { phase: "error", modelId: "gemini-4-hydrogen" },
				activityTick: 0,
				onStop: () => undefined,
			}),
		);
		expect(failed).toBe("");
	});
});
