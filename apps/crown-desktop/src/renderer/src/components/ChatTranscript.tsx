import type { ChatMessage, PlanDecision } from "@shared/api";
import ReactMarkdown from "react-markdown";
import { ApprovalCard } from "@/components/ApprovalCard";
import { PlanCard } from "@/components/PlanCard";
import { QuestionCard } from "@/components/QuestionCard";
import { ToolActivity } from "@/components/ToolActivity";
import { TurnStatus } from "@/components/TurnStatus";
import { Button } from "@/components/ui/button";
import type { TurnPhaseState } from "@/lib/turn-status";

export const EMPTY_PROMPTS = [
	"Explain this project",
	"Find likely bugs",
	"Plan a new feature",
] as const;

interface ChatTranscriptProps {
	messages: ChatMessage[];
	running: boolean;
	loading: boolean;
	loadingSession: boolean;
	error: string | null;
	noApiKey: boolean;
	projectPath: string;
	turnPhase: TurnPhaseState | null;
	activityTick: number;
	onOpenSettings: () => void;
	onPrompt: (prompt: string) => void;
	onStop: () => void;
	onApprove: (requestId: string) => Promise<void> | void;
	onReject: (requestId: string) => Promise<void> | void;
	onAnswerQuestion: (requestId: string, answer: string) => Promise<void> | void;
	onPlanDecision: (
		planId: string,
		decision: PlanDecision,
		comment?: string,
	) => Promise<boolean> | boolean;
}

export function ChatTranscript({
	messages,
	running,
	loading,
	loadingSession,
	error,
	noApiKey,
	projectPath,
	turnPhase,
	activityTick,
	onOpenSettings,
	onPrompt,
	onStop,
	onApprove,
	onReject,
	onAnswerQuestion,
	onPlanDecision,
}: ChatTranscriptProps) {
	if (loading) {
		return (
			<div className="flex min-h-full items-center justify-center px-6 py-10">
				<p className="text-[13px] text-muted-foreground">Loading…</p>
			</div>
		);
	}

	if (noApiKey) {
		return (
			<div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col items-center justify-center px-6 py-10 text-center">
				<p className="text-[15px] font-medium text-foreground">
					Add an API key to start.
				</p>
				<Button variant="secondary" className="mt-4" onClick={onOpenSettings}>
					Open Settings
				</Button>
			</div>
		);
	}

	const visibleMessages = messages.filter((message) => {
		if (message.role === "assistant") {
			return (
				message.text.trim().length > 0 ||
				(message.tools?.length ?? 0) > 0 ||
				(message.approvals?.length ?? 0) > 0 ||
				(message.questions?.length ?? 0) > 0 ||
				(message.plans?.length ?? 0) > 0 ||
				Boolean(message.model)
			);
		}
		return true;
	});

	// Show the model name once per turn: on the first assistant message after
	// a user message. A restored turn can hold several assistant messages.
	let showModelNext = true;
	const renderedMessages = visibleMessages.map((message) => {
		if (message.role === "user") {
			showModelNext = true;
			return { message, showModel: false };
		}
		const showModel = showModelNext && Boolean(message.model);
		if (showModel) showModelNext = false;
		return { message, showModel };
	});

	if (visibleMessages.length === 0 && !running && !loadingSession) {
		return (
			<div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col items-center justify-center px-6 py-10">
				<h2 className="text-center text-[20px] font-semibold tracking-[-0.02em] text-foreground">
					What are we working on?
				</h2>
				<div className="mt-5 flex flex-wrap justify-center gap-2">
					{EMPTY_PROMPTS.map((prompt) => (
						<button
							key={prompt}
							type="button"
							onClick={() => onPrompt(prompt)}
							className="rounded-lg border border-border bg-surface px-3.5 py-2 text-[13px] text-foreground transition-colors duration-150 hover:border-foreground/25"
						>
							{prompt}
						</button>
					))}
				</div>
			</div>
		);
	}

	return (
		<div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col gap-4 px-6 py-8">
			{loadingSession ? (
				<p className="text-center text-[13px] text-muted-foreground">
					Loading session…
				</p>
			) : null}
			{renderedMessages.map(({ message, showModel }) =>
				message.role === "user" ? (
					<div key={message.id} className="flex justify-end">
						<div className="max-w-[85%] rounded-lg border border-border bg-surface px-3.5 py-2.5 text-[14px] leading-[1.55] whitespace-pre-wrap break-words text-foreground">
							{message.text}
						</div>
					</div>
				) : (
					<div key={message.id} className="flex flex-col gap-2">
						{showModel && message.model ? (
							<p className="text-[11px] text-muted-foreground">
								{message.model.providerLabel} · {message.model.modelName}
							</p>
						) : null}
						{message.questions && message.questions.length > 0 ? (
							<div className="flex flex-col gap-1.5">
								{message.questions.map((question) => (
									<QuestionCard
										key={question.requestId}
										question={question}
										onAnswer={onAnswerQuestion}
									/>
								))}
							</div>
						) : null}
						{message.approvals && message.approvals.length > 0 ? (
							<div className="flex flex-col gap-1.5">
								{message.approvals.map((approval) => (
									<ApprovalCard
										key={approval.requestId}
										approval={approval}
										folder={projectPath}
										onApprove={onApprove}
										onReject={onReject}
									/>
								))}
							</div>
						) : null}
						{message.tools && message.tools.length > 0 ? (
							<div className="flex flex-col gap-1.5">
								{message.tools.map((tool) => (
									<ToolActivity key={tool.callId} tool={tool} />
								))}
							</div>
						) : null}
						{message.text.trim() ? (
							<div className="chat-markdown text-[14px] leading-[1.55] text-foreground">
								<ReactMarkdown>{message.text}</ReactMarkdown>
							</div>
						) : null}
						{message.plans && message.plans.length > 0 ? (
							<div className="flex flex-col gap-2">
								{message.plans.map((entry) => (
									<PlanCard
										key={entry.planId}
										entry={entry}
										running={running}
										folder={projectPath}
										onDecision={onPlanDecision}
									/>
								))}
							</div>
						) : null}
					</div>
				),
			)}
			<TurnStatus
				running={running}
				state={turnPhase}
				activityTick={activityTick}
				onStop={onStop}
			/>
			{error ? (
				<p role="alert" className="text-[13px] text-danger">
					{error}
				</p>
			) : null}
		</div>
	);
}
