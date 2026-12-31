import type {
	ChatMessage,
	ChatPlanEntry,
	ProposedPlan,
} from "../../../shared/api";

export const MAX_VISIBLE_PLAN_FILES = 6;

/** Adds a plan to the turn that produced it and supersedes every older plan. */
export function addPlanToTurn(
	messages: ChatMessage[],
	turnId: string,
	planId: string,
	plan: ProposedPlan,
): ChatMessage[] {
	const entry: ChatPlanEntry = { planId, plan, superseded: false };
	const base = messages.some((message) => message.id === turnId)
		? messages
		: [
				...messages,
				{ id: turnId, role: "assistant" as const, text: "", tools: [] },
			];
	return base.map((message) => {
		const plans = message.plans ?? [];
		if (message.id === turnId) {
			const kept = plans
				.filter((item) => item.planId !== planId)
				.map((item) =>
					item.superseded ? item : { ...item, superseded: true },
				);
			return { ...message, plans: [...kept, entry] };
		}
		if (!plans.some((item) => !item.superseded)) {
			return message;
		}
		return {
			...message,
			plans: plans.map((item) =>
				item.superseded ? item : { ...item, superseded: true },
			),
		};
	});
}

/** Marks every plan as read-only after the user sends a new message. */
export function supersedeAllPlans(messages: ChatMessage[]): ChatMessage[] {
	return messages.map((message) => {
		const plans = message.plans;
		if (!plans?.some((item) => !item.superseded)) {
			return message;
		}
		return {
			...message,
			plans: plans.map((item) =>
				item.superseded ? item : { ...item, superseded: true },
			),
		};
	});
}

export function planActionsDisabled(
	entry: Pick<ChatPlanEntry, "superseded">,
	running: boolean,
): boolean {
	return entry.superseded || running;
}

export function visiblePlanFiles(
	files: readonly string[],
	expanded: boolean,
): string[] {
	return expanded ? [...files] : files.slice(0, MAX_VISIBLE_PLAN_FILES);
}

export function hiddenPlanFileCount(files: readonly string[]): number {
	return Math.max(0, files.length - MAX_VISIBLE_PLAN_FILES);
}
