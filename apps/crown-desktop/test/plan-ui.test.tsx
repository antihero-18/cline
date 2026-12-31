import { describe, expect, test } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PlanCard } from "../src/renderer/src/components/PlanCard";
import {
	addPlanToTurn,
	hasOpenPlan,
	hiddenPlanFileCount,
	planActionsDisabled,
	setPlanDecision,
	supersedeAllPlans,
	visiblePlanFiles,
} from "../src/renderer/src/lib/plan";
import type {
	ChatMessage,
	ChatPlanEntry,
	ProposedPlan,
} from "../src/shared/api";

const folder = "C:\\work\\demo";
const onDecision = () => true;

const samplePlan: ProposedPlan = {
	summary: "Add a greeting file.",
	steps: ["Create greeting.ts", "Export a greet function"],
	files: ["greeting.ts"],
	questions: [],
	verification: "Run the unit test for greet.",
};

function baseMessages(): ChatMessage[] {
	return [
		{ id: "user-1", role: "user", text: "Plan a change" },
		{ id: "turn-1", role: "assistant", text: "", tools: [] },
	];
}

describe("plan chat state", () => {
	test("stores a plan by id on the turn that produced it", () => {
		const next = addPlanToTurn(baseMessages(), "turn-1", "plan-1", samplePlan);
		const plans = next.find((message) => message.id === "turn-1")?.plans;
		expect(plans?.length).toBe(1);
		expect(plans?.[0]?.planId).toBe("plan-1");
		expect(plans?.[0]?.plan).toEqual(samplePlan);
		expect(plans?.[0]?.superseded).toBe(false);
	});

	test("a newer plan supersedes the older plan", () => {
		const first = addPlanToTurn(baseMessages(), "turn-1", "plan-1", samplePlan);
		const withSecondTurn: ChatMessage[] = [
			...first,
			{ id: "user-2", role: "user", text: "Change it" },
			{ id: "turn-2", role: "assistant", text: "", tools: [] },
		];
		const nextPlan: ProposedPlan = {
			...samplePlan,
			summary: "Add a greeting module instead.",
		};
		const next = addPlanToTurn(withSecondTurn, "turn-2", "plan-2", nextPlan);
		const allPlans = next.flatMap((message) => message.plans ?? []);
		const oldPlan = allPlans.find((entry) => entry.planId === "plan-1");
		const newPlan = allPlans.find((entry) => entry.planId === "plan-2");
		expect(oldPlan?.superseded).toBe(true);
		expect(newPlan?.superseded).toBe(false);
		expect(newPlan?.plan.summary).toBe("Add a greeting module instead.");
	});

	test("a newer plan in the same turn supersedes the older one", () => {
		const first = addPlanToTurn(baseMessages(), "turn-1", "plan-1", samplePlan);
		const next = addPlanToTurn(first, "turn-1", "plan-2", samplePlan);
		const plans = next.find((message) => message.id === "turn-1")?.plans;
		expect(plans?.map((entry) => entry.planId)).toEqual(["plan-1", "plan-2"]);
		expect(plans?.[0]?.superseded).toBe(true);
		expect(plans?.[1]?.superseded).toBe(false);
	});

	test("a new user message supersedes every open plan", () => {
		const withPlan = addPlanToTurn(
			baseMessages(),
			"turn-1",
			"plan-1",
			samplePlan,
		);
		const next = supersedeAllPlans(withPlan);
		const plans = next.flatMap((message) => message.plans ?? []);
		expect(plans.every((entry) => entry.superseded)).toBe(true);
	});

	test("plan actions are disabled while a turn is running and after a decision", () => {
		const open: Pick<ChatPlanEntry, "superseded" | "decision"> = {
			superseded: false,
		};
		expect(planActionsDisabled(open, true)).toBe(true);
		expect(planActionsDisabled(open, false)).toBe(false);
		expect(planActionsDisabled({ superseded: true }, false)).toBe(true);
		expect(planActionsDisabled({ superseded: true }, true)).toBe(true);
		expect(
			planActionsDisabled({ superseded: false, decision: "approve" }, false),
		).toBe(true);
	});

	test("a decision marks the plan and closes it for more decisions", () => {
		const withPlan = addPlanToTurn(
			baseMessages(),
			"turn-1",
			"plan-1",
			samplePlan,
		);
		expect(hasOpenPlan(withPlan)).toBe(true);
		const decided = setPlanDecision(withPlan, "plan-1", "approve_auto");
		const entry = decided.flatMap((message) => message.plans ?? [])[0];
		expect(entry?.decision).toBe("approve_auto");
		expect(hasOpenPlan(decided)).toBe(false);
	});

	test("long file lists collapse after 6 entries", () => {
		const files = Array.from(
			{ length: 9 },
			(_, index) => `src/file-${index}.ts`,
		);
		expect(visiblePlanFiles(files, false).length).toBe(6);
		expect(visiblePlanFiles(files, true).length).toBe(9);
		expect(hiddenPlanFileCount(files)).toBe(3);
		expect(hiddenPlanFileCount(files.slice(0, 4))).toBe(0);
	});
});

describe("PlanCard rendering", () => {
	test("renders plan text as escaped plain text with ordered steps", () => {
		const html = renderToStaticMarkup(
			React.createElement(PlanCard, {
				running: false,
				folder,
				onDecision,
				entry: {
					planId: "plan-1",
					superseded: false,
					plan: {
						...samplePlan,
						summary: '<script>alert("xss")</script>',
						steps: ["Use <b>bold</b> safely"],
					},
				},
			}),
		);
		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;script&gt;");
		expect(html).not.toContain("<b>bold</b>");
		expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
		expect(html).toContain("<ol");
		expect(html).toContain("<li");
		expect(html).toContain("Waiting for review");
		expect(html).toContain("Creates or changes");
		expect(html).toContain("How we&#x27;ll verify");
		expect(html).not.toContain("Open questions");
	});

	test("renders buttons in order with no default focus", () => {
		const html = renderToStaticMarkup(
			React.createElement(PlanCard, {
				running: false,
				folder,
				onDecision,
				entry: { planId: "plan-1", superseded: false, plan: samplePlan },
			}),
		);
		const reject = html.indexOf(">Reject<");
		const comment = html.indexOf("Approve with comment");
		const auto = html.indexOf("Approve and switch to auto mode");
		expect(reject).toBeGreaterThan(-1);
		expect(comment).toBeGreaterThan(reject);
		expect(auto).toBeGreaterThan(comment);
		expect(html).not.toContain("Wired up in the next step");
		expect(html).not.toContain('aria-disabled="true"');
		expect(html.toLowerCase()).not.toContain("autofocus");
		expect(html).toContain(
			"Auto mode only auto-approves file edits inside this project.",
		);
	});

	test("disables the buttons while a turn is running", () => {
		const html = renderToStaticMarkup(
			React.createElement(PlanCard, {
				running: true,
				folder,
				onDecision,
				entry: { planId: "plan-1", superseded: false, plan: samplePlan },
			}),
		);
		expect(html.match(/aria-disabled="true"/g)?.length).toBe(3);
	});

	test("shows open questions only when present", () => {
		const html = renderToStaticMarkup(
			React.createElement(PlanCard, {
				running: false,
				folder,
				onDecision,
				entry: {
					planId: "plan-1",
					superseded: false,
					plan: { ...samplePlan, questions: ["Keep the old export?"] },
				},
			}),
		);
		expect(html).toContain("Open questions");
		expect(html).toContain("Keep the old export?");
	});

	test("superseded plans are read-only and show no buttons", () => {
		const html = renderToStaticMarkup(
			React.createElement(PlanCard, {
				running: false,
				folder,
				onDecision,
				entry: { planId: "plan-1", superseded: true, plan: samplePlan },
			}),
		);
		expect(html).toContain("Superseded");
		expect(html).not.toContain("Waiting for review");
		expect(html).not.toContain("Reject");
		expect(html).not.toContain("Approve and switch to auto mode");
		expect(html).toContain("Add a greeting file.");
	});

	test("decided plans show their status and no buttons", () => {
		const cases: Array<[ChatPlanEntry["decision"], string]> = [
			["reject", "Rejected"],
			["approve", "Approved"],
			["approve_auto", "Approved (auto)"],
		];
		for (const [decision, label] of cases) {
			const html = renderToStaticMarkup(
				React.createElement(PlanCard, {
					running: false,
					folder,
					onDecision,
					entry: {
						planId: "plan-1",
						superseded: false,
						decision,
						plan: samplePlan,
					},
				}),
			);
			expect(html).toContain(label);
			expect(html).not.toContain("Waiting for review");
			expect(html).not.toContain(">Reject<");
			expect(html).not.toContain("Approve with comment");
		}
	});
});
