import type {
	ChatApproval,
	ChatMessage,
	ChatQuestion,
	ChatToolActivity,
	ChatTurnModel,
	ModelSelection,
	PlanDecision,
	ProjectSession,
	ProposedPlan,
	ProviderKeyStatus,
	ProviderModels,
	RecentProject,
	SessionMode,
	TurnPhase,
} from "@shared/api";
import { engineEventSchemas } from "@shared/ipc";
import {
	type ProviderId,
	supportsThinkingLevel,
	THINKING_LEVELS,
	type ThinkingLevel,
} from "@shared/providers";
import { GitBranch, Menu } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatTranscript } from "@/components/ChatTranscript";
import { Button } from "@/components/ui/button";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar";
import {
	addPlanToTurn,
	hasOpenPlan,
	setPlanDecision,
	supersedeAllPlans,
} from "@/lib/plan";
import type { TurnPhaseState } from "@/lib/turn-status";
import { useMediaQuery } from "@/lib/useMediaQuery";

interface WorkspaceScreenProps {
	project: RecentProject;
	newTaskSignal: number;
	onOpenSettings: () => void;
}

function errorMessage(error: unknown): string {
	if (error instanceof Error && error.message.trim()) {
		return error.message;
	}
	return "Connor could not finish the request. Try again.";
}

function updateStreamTool(
	prev: ChatMessage[],
	streamId: string,
	callId: string,
	patch: (tool: ChatToolActivity) => ChatToolActivity,
): ChatMessage[] {
	return prev.map((message) =>
		message.id === streamId && message.tools
			? {
					...message,
					tools: message.tools.map((tool) =>
						tool.callId === callId ? patch(tool) : tool,
					),
				}
			: message,
	);
}

function updateApprovalDecision(
	prev: ChatMessage[],
	requestId: string,
	decision: "approved" | "rejected",
): ChatMessage[] {
	return prev.map((message) =>
		message.approvals?.some((entry) => entry.requestId === requestId)
			? {
					...message,
					approvals: message.approvals.map((entry) =>
						entry.requestId === requestId ? { ...entry, decision } : entry,
					),
				}
			: message,
	);
}

function updateQuestionAnswer(
	prev: ChatMessage[],
	requestId: string,
	answer: string,
): ChatMessage[] {
	return prev.map((message) =>
		message.questions?.some((entry) => entry.requestId === requestId)
			? {
					...message,
					questions: message.questions.map((entry) =>
						entry.requestId === requestId ? { ...entry, answer } : entry,
					),
				}
			: message,
	);
}

export function WorkspaceScreen({
	project,
	newTaskSignal,
	onOpenSettings,
}: WorkspaceScreenProps) {
	const isWide = useMediaQuery("(min-width: 1000px)");
	const [models, setModels] = useState<ProviderModels[]>([]);
	const [keyStatuses, setKeyStatuses] = useState<ProviderKeyStatus[] | null>(
		null,
	);
	const [sessions, setSessions] = useState<ProjectSession[]>([]);
	const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
	const [messages, setMessages] = useState<ChatMessage[]>([]);
	const [selection, setSelection] = useState<ModelSelection | null>(null);
	const [thinkingLevels, setThinkingLevels] = useState<
		Record<string, ThinkingLevel>
	>({});
	const [mode, setMode] = useState<SessionMode>("plan");
	const [autoMode, setAutoMode] = useState(false);
	const [input, setInput] = useState("");
	const [running, setRunning] = useState(false);
	const [loading, setLoading] = useState(true);
	const [loadingSession, setLoadingSession] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [turnPhase, setTurnPhase] = useState<TurnPhaseState | null>(null);
	const [activityTick, setActivityTick] = useState(0);
	const [sidebarOpen, setSidebarOpen] = useState(false);

	const activeSessionRef = useRef<string | null>(null);
	const streamingIdRef = useRef<string | null>(null);
	const stopRequestedRef = useRef(false);
	const scrollRef = useRef<HTMLDivElement>(null);
	const nearBottomRef = useRef(true);
	const lastSignalRef = useRef(newTaskSignal);
	const messagesRef = useRef(messages);
	messagesRef.current = messages;

	const hasApiKey = useMemo(
		() => keyStatuses?.some((status) => status.hasKey) ?? false,
		[keyStatuses],
	);

	const availableModels = useMemo(
		() =>
			models
				.map((provider) => ({
					...provider,
					models: provider.models.filter(() =>
						keyStatuses?.some(
							(status) =>
								status.providerId === provider.providerId && status.hasKey,
						),
					),
				}))
				.filter((provider) => provider.models.length > 0),
		[models, keyStatuses],
	);

	const refreshSessions = useCallback(async () => {
		try {
			const opened = await window.crown.openProject(project.path);
			setSessions(opened.sessions);
		} catch {
			// Keep the current list if the folder is temporarily unreadable.
		}
	}, [project.path]);

	useEffect(() => {
		let active = true;
		activeSessionRef.current = null;
		streamingIdRef.current = null;
		stopRequestedRef.current = false;
		setActiveSessionId(null);
		setMessages([]);
		setInput("");
		setError(null);
		setRunning(false);
		setMode("plan");
		setAutoMode(false);
		setTurnPhase(null);
		setActivityTick(0);
		setLoading(true);
		Promise.all([
			window.crown.listModels(),
			window.crown.listProviderKeys(),
			window.crown.openProject(project.path),
		])
			.then(([modelList, keys, opened]) => {
				if (!active) return;
				setModels(modelList);
				setKeyStatuses(keys);
				setSessions(opened.sessions);
				const firstWithKey = keys.find((status) => status.hasKey);
				const provider = modelList.find(
					(item) => item.providerId === firstWithKey?.providerId,
				);
				if (provider?.defaultModelId) {
					setSelection({
						providerId: provider.providerId,
						modelId: provider.defaultModelId,
						...(supportsThinkingLevel(
							provider.providerId,
							provider.defaultModelId,
						)
							? { thinkingLevel: "low" as const }
							: {}),
					});
				} else {
					setSelection(null);
				}
			})
			.catch((err: unknown) => {
				if (active) setError(errorMessage(err));
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, [project.path]);

	const startNewTask = useCallback(() => {
		if (running) return;
		const previous = activeSessionRef.current;
		if (previous) {
			// Leaving a session with a waiting plan rejects that plan.
			if (hasOpenPlan(messagesRef.current)) {
				void window.crown.abort(previous).catch(() => undefined);
			} else if (autoMode) {
				void window.crown.setMode(previous, "plan").catch(() => undefined);
			}
		}
		activeSessionRef.current = null;
		streamingIdRef.current = null;
		stopRequestedRef.current = false;
		setActiveSessionId(null);
		setMessages([]);
		setInput("");
		setError(null);
		setMode("plan");
		setAutoMode(false);
		setTurnPhase(null);
		setActivityTick(0);
		setSidebarOpen(false);
	}, [running, autoMode]);

	useEffect(() => {
		if (newTaskSignal !== lastSignalRef.current) {
			lastSignalRef.current = newTaskSignal;
			startNewTask();
		}
	}, [newTaskSignal, startNewTask]);

	useEffect(() => {
		if (!sidebarOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				event.preventDefault();
				setSidebarOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [sidebarOpen]);

	useEffect(() => {
		const unsubscribe = window.crown.onEngineEvent((event) => {
			const { type, ...payload } = event as { type: string } & Record<
				string,
				unknown
			>;
			const schema =
				engineEventSchemas[type as keyof typeof engineEventSchemas];
			if (!schema) return;
			const parsed = schema.safeParse(payload);
			if (!parsed.success) return;
			const data = parsed.data as Record<string, unknown>;
			const sessionId =
				typeof data.sessionId === "string" ? data.sessionId : undefined;

			if (type === "turnPhase") {
				if (sessionId && sessionId !== activeSessionRef.current) return;
				const nextPhase = String(data.phase ?? "") as TurnPhase;
				if (!nextPhase) return;
				setTurnPhase({
					phase: nextPhase,
					...(typeof data.modelId === "string"
						? { modelId: data.modelId }
						: {}),
					...(typeof data.modelName === "string"
						? { modelName: data.modelName }
						: {}),
					...(typeof data.toolName === "string"
						? { toolName: data.toolName }
						: {}),
				});
				setActivityTick((count) => count + 1);
				return;
			}

			if (type === "turnStarted") {
				if (sessionId && sessionId !== activeSessionRef.current) return;
				const model: ChatTurnModel = {
					providerId: data.providerId as ChatTurnModel["providerId"],
					providerLabel: String(data.providerLabel ?? ""),
					modelId: String(data.modelId ?? ""),
					modelName: String(data.modelName ?? data.modelId ?? ""),
				};
				const id = streamingIdRef.current;
				if (!id) return;
				setMessages((prev) =>
					prev.map((message) =>
						message.id === id ? { ...message, model } : message,
					),
				);
				return;
			}

			if (type === "textDelta") {
				if (sessionId !== activeSessionRef.current) return;
				const text = typeof data.text === "string" ? data.text : "";
				if (!text) return;
				setActivityTick((count) => count + 1);
				if (!streamingIdRef.current) {
					streamingIdRef.current = `stream-${Date.now()}`;
				}
				const id = streamingIdRef.current;
				setMessages((prev) => {
					if (!prev.some((message) => message.id === id)) {
						return [...prev, { id, role: "assistant", text, tools: [] }];
					}
					return prev.map((message) =>
						message.id === id
							? { ...message, text: message.text + text }
							: message,
					);
				});
				return;
			}

			if (type === "toolStarted") {
				if (sessionId !== activeSessionRef.current) return;
				if (!streamingIdRef.current) {
					streamingIdRef.current = `stream-${Date.now()}`;
				}
				const id = streamingIdRef.current;
				const callId = String(data.callId ?? "");
				if (!callId) return;
				setActivityTick((count) => count + 1);
				const tool: ChatToolActivity = {
					callId,
					toolName: String(data.toolName ?? "tool"),
					input: data.input ?? null,
					status: "running",
				};
				setMessages((prev) => {
					if (!prev.some((message) => message.id === id)) {
						return [
							...prev,
							{ id, role: "assistant", text: "", tools: [tool] },
						];
					}
					return prev.map((message) => {
						if (message.id !== id) return message;
						const tools = message.tools ?? [];
						if (tools.some((entry) => entry.callId === callId)) {
							return {
								...message,
								tools: tools.map((entry) =>
									entry.callId === callId ? tool : entry,
								),
							};
						}
						return { ...message, tools: [...tools, tool] };
					});
				});
				return;
			}

			if (type === "toolFinished") {
				if (sessionId !== activeSessionRef.current) return;
				const id = streamingIdRef.current;
				const callId = String(data.callId ?? "");
				if (!id || !callId) return;
				setActivityTick((count) => count + 1);
				const isError = data.isError === true;
				setMessages((prev) =>
					updateStreamTool(prev, id, callId, (tool) => ({
						...tool,
						status: isError ? "error" : "done",
						isError,
						output: data.result,
					})),
				);
				return;
			}

			if (type === "approvalNeeded") {
				if (sessionId !== activeSessionRef.current) return;
				if (!streamingIdRef.current) {
					streamingIdRef.current = `stream-${Date.now()}`;
				}
				const id = streamingIdRef.current;
				const requestId = String(data.requestId ?? "");
				if (!requestId) return;
				setActivityTick((count) => count + 1);
				const approval: ChatApproval = {
					requestId,
					toolName: String(data.toolName ?? "tool"),
					input: data.input ?? null,
				};
				setMessages((prev) => {
					if (!prev.some((message) => message.id === id)) {
						return [
							...prev,
							{
								id,
								role: "assistant",
								text: "",
								tools: [],
								approvals: [approval],
							},
						];
					}
					return prev.map((message) => {
						if (message.id !== id) return message;
						const approvals = message.approvals ?? [];
						if (approvals.some((entry) => entry.requestId === requestId)) {
							return message;
						}
						return { ...message, approvals: [...approvals, approval] };
					});
				});
				return;
			}

			if (type === "questionAsked") {
				if (sessionId !== activeSessionRef.current) return;
				if (!streamingIdRef.current) {
					streamingIdRef.current = `stream-${Date.now()}`;
				}
				const id = streamingIdRef.current;
				const requestId = String(data.requestId ?? "");
				const questionText = String(data.question ?? "");
				if (!requestId || !questionText) return;
				setActivityTick((count) => count + 1);
				const options = Array.isArray(data.options)
					? data.options.map(String)
					: undefined;
				const question: ChatQuestion = {
					requestId,
					question: questionText,
					...(options ? { options } : {}),
				};
				setMessages((prev) => {
					if (!prev.some((message) => message.id === id)) {
						return [
							...prev,
							{
								id,
								role: "assistant",
								text: "",
								tools: [],
								questions: [question],
							},
						];
					}
					return prev.map((message) => {
						if (message.id !== id) return message;
						const questions = message.questions ?? [];
						if (questions.some((entry) => entry.requestId === requestId)) {
							return message;
						}
						return { ...message, questions: [...questions, question] };
					});
				});
				return;
			}

			if (type === "planProposed") {
				if (sessionId !== activeSessionRef.current) return;
				if (!streamingIdRef.current) {
					streamingIdRef.current = `stream-${Date.now()}`;
				}
				const id = streamingIdRef.current;
				const planId = String(data.planId ?? "");
				if (!planId) return;
				setActivityTick((count) => count + 1);
				const plan = data.plan as ProposedPlan;
				setMessages((prev) => addPlanToTurn(prev, id, planId, plan));
				return;
			}

			if (type === "error") {
				if (sessionId && sessionId !== activeSessionRef.current) return;
				setError(String(data.message ?? "Connor hit an error."));
				setTurnPhase({ phase: "error" });
				setActivityTick((count) => count + 1);
				return;
			}

			if (type === "turnFinished") {
				if (sessionId !== activeSessionRef.current) return;
				setRunning(false);
				setTurnPhase(null);
				void refreshSessions();
			}
		});
		return unsubscribe;
	}, [refreshSessions]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: follow new output when messages or running state changes
	useEffect(() => {
		const el = scrollRef.current;
		if (el && nearBottomRef.current) {
			el.scrollTop = el.scrollHeight;
		}
	}, [messages, running]);

	const onScroll = () => {
		const el = scrollRef.current;
		if (!el) return;
		nearBottomRef.current =
			el.scrollHeight - el.scrollTop - el.clientHeight < 80;
	};

	const sendMessage = useCallback(
		async (raw: string) => {
			const text = raw.trim();
			if (!text || running) return;
			if (!hasApiKey) {
				setError("Add an API key in Settings to start.");
				return;
			}
			if (!selection) {
				setError("Pick a model first.");
				return;
			}
			setError(null);
			setInput("");
			stopRequestedRef.current = false;
			const streamId = `stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			streamingIdRef.current = streamId;
			nearBottomRef.current = true;
			setRunning(true);
			setTurnPhase({ phase: "connecting", modelId: selection.modelId });
			setActivityTick((count) => count + 1);
			setMessages((prev) => [
				...supersedeAllPlans(prev),
				{ id: `user-${Date.now()}`, role: "user", text },
				{ id: streamId, role: "assistant", text: "", tools: [] },
			]);
			try {
				let sessionId = activeSessionRef.current;
				if (!sessionId) {
					const started = await window.crown.startSession(
						project.path,
						selection,
						mode,
					);
					sessionId = started.sessionId;
					activeSessionRef.current = sessionId;
					setActiveSessionId(sessionId);
					void refreshSessions();
					if (stopRequestedRef.current) {
						setRunning(false);
						return;
					}
				}
				// The picker's current model applies to the next message in any
				// session, including a saved one.
				await window.crown.send(sessionId, text, selection);
			} catch (err) {
				setError(errorMessage(err));
				setRunning(false);
			}
		},
		[running, hasApiKey, selection, mode, project.path, refreshSessions],
	);

	const decideApproval = useCallback(
		async (requestId: string, decision: "approved" | "rejected") => {
			const sessionId = activeSessionRef.current;
			if (!sessionId) return;
			try {
				if (decision === "approved") {
					await window.crown.approve(sessionId, requestId);
				} else {
					await window.crown.reject(sessionId, requestId);
				}
				setMessages((prev) =>
					updateApprovalDecision(prev, requestId, decision),
				);
			} catch (err) {
				setError(errorMessage(err));
			}
		},
		[],
	);

	const answerQuestion = useCallback(
		async (requestId: string, answer: string) => {
			const sessionId = activeSessionRef.current;
			if (!sessionId) return;
			try {
				await window.crown.answerQuestion(sessionId, requestId, answer);
				setMessages((prev) => updateQuestionAnswer(prev, requestId, answer));
			} catch (err) {
				setError(errorMessage(err));
			}
		},
		[],
	);

	const changeMode = useCallback(
		async (next: SessionMode) => {
			if (running || next === mode) return;
			const sessionId = activeSessionRef.current;
			if (!sessionId) {
				setMode(next);
				if (next === "plan") setAutoMode(false);
				return;
			}
			try {
				await window.crown.setMode(sessionId, next);
				setMode(next);
				if (next === "plan") setAutoMode(false);
			} catch (err) {
				setError(errorMessage(err));
			}
		},
		[running, mode],
	);

	const turnOffAuto = useCallback(async () => {
		const sessionId = activeSessionRef.current;
		if (sessionId) {
			try {
				// Mode Act is already on; this call turns auto mode off.
				await window.crown.setMode(sessionId, "act");
			} catch (err) {
				setError(errorMessage(err));
				return;
			}
		}
		setAutoMode(false);
	}, []);

	const decidePlan = useCallback(
		async (planId: string, decision: PlanDecision, comment?: string) => {
			const sessionId = activeSessionRef.current;
			if (!sessionId || running) return false;
			try {
				const result = await window.crown.planDecision(
					planId,
					decision,
					comment,
				);
				if (!result.accepted || !result.message) return false;
				if (decision !== "reject") setMode("act");
				if (decision === "approve_auto") setAutoMode(true);
				const streamId = `stream-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
				streamingIdRef.current = streamId;
				stopRequestedRef.current = false;
				nearBottomRef.current = true;
				setMessages((prev) => [
					...setPlanDecision(prev, planId, decision),
					{
						id: `user-${Date.now()}`,
						role: "user",
						text: result.message ?? "",
					},
					{ id: streamId, role: "assistant", text: "", tools: [] },
				]);
				setRunning(true);
				setTurnPhase({
					phase: "connecting",
					...(selection ? { modelId: selection.modelId } : {}),
				});
				setActivityTick((count) => count + 1);
				return true;
			} catch (err) {
				setError(errorMessage(err));
				return false;
			}
		},
		[running, selection],
	);

	const stop = useCallback(async () => {
		stopRequestedRef.current = true;
		const sessionId = activeSessionRef.current;
		if (!sessionId) {
			setRunning(false);
			return;
		}
		try {
			await window.crown.abort(sessionId);
		} catch (err) {
			setError(errorMessage(err));
		} finally {
			setRunning(false);
			setTurnPhase(null);
			setActivityTick(0);
		}
	}, []);

	const openSession = useCallback(
		async (sessionId: string) => {
			if (running) return;
			setSidebarOpen(false);
			const previous = activeSessionRef.current;
			if (previous && previous !== sessionId) {
				if (hasOpenPlan(messagesRef.current)) {
					await window.crown.abort(previous).catch(() => undefined);
				} else if (autoMode) {
					await window.crown.setMode(previous, "plan").catch(() => undefined);
				}
			}
			activeSessionRef.current = sessionId;
			setAutoMode(false);
			setTurnPhase(null);
			setActivityTick(0);
			streamingIdRef.current = null;
			nearBottomRef.current = true;
			setActiveSessionId(sessionId);
			setError(null);
			setLoadingSession(true);
			try {
				// A session the engine still holds may be in Act mode. Reset it to
				// Plan so the toggle matches the engine. Stored-only sessions are
				// already in Plan mode and this call returns at once.
				await window.crown.setMode(sessionId, "plan").catch(() => undefined);
				setMode("plan");
				const loaded = await window.crown.readMessages(sessionId);
				if (activeSessionRef.current === sessionId) {
					setMessages(loaded);
				}
			} catch (err) {
				setError(errorMessage(err));
			} finally {
				setLoadingSession(false);
			}
		},
		[running, autoMode],
	);

	const sidebar = (
		<WorkspaceSidebar
			projectName={project.name}
			projectPath={project.path}
			sessions={sessions}
			activeSessionId={activeSessionId}
			busy={running}
			onSelectSession={(sessionId) => void openSession(sessionId)}
			onNewTask={startNewTask}
			onOpenSettings={onOpenSettings}
		/>
	);

	const activeTitle =
		sessions.find((session) => session.sessionId === activeSessionId)?.title ??
		"New task";

	return (
		<div className="flex h-full bg-background">
			{isWide ? (
				<div className="w-[248px] shrink-0">{sidebar}</div>
			) : sidebarOpen ? (
				<div className="fixed inset-0 z-40 flex">
					<button
						type="button"
						aria-label="Close sidebar"
						className="absolute inset-0 bg-black/40"
						onClick={() => setSidebarOpen(false)}
					/>
					<div className="relative z-10 h-full w-[272px]">
						<WorkspaceSidebar
							projectName={project.name}
							projectPath={project.path}
							sessions={sessions}
							activeSessionId={activeSessionId}
							busy={running}
							onSelectSession={(sessionId) => void openSession(sessionId)}
							onNewTask={startNewTask}
							onOpenSettings={onOpenSettings}
							onClose={() => setSidebarOpen(false)}
						/>
					</div>
				</div>
			) : null}

			<div className="flex min-w-0 flex-1 flex-col">
				<header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-border px-4">
					<div className="flex min-w-0 items-center gap-2">
						{!isWide ? (
							<Button
								variant="ghost"
								size="icon"
								aria-label="Open sidebar"
								title="Open sidebar"
								onClick={() => setSidebarOpen(true)}
							>
								<Menu className="size-4" aria-hidden />
							</Button>
						) : null}
						<h1 className="truncate font-medium text-foreground">
							{activeTitle}
						</h1>
					</div>
					<div className="flex shrink-0 items-center gap-2">
						{autoMode ? (
							<div className="flex items-center gap-1.5 rounded-md border border-primary/60 bg-primary/10 px-2 py-0.5 text-[11px] text-foreground">
								<span className="font-medium">Auto</span>
								<button
									type="button"
									disabled={running}
									onClick={() => void turnOffAuto()}
									className="rounded-sm underline underline-offset-2 text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60"
								>
									Turn off
								</button>
							</div>
						) : null}
						<span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
							<GitBranch className="size-3.5" aria-hidden />
							Not connected
						</span>
					</div>
				</header>

				<div
					ref={scrollRef}
					onScroll={onScroll}
					className="flex-1 overflow-y-auto"
				>
					<ChatTranscript
						messages={messages}
						running={running}
						loading={loading}
						loadingSession={loadingSession}
						error={error}
						noApiKey={!loading && !hasApiKey}
						projectPath={project.path}
						turnPhase={turnPhase}
						activityTick={activityTick}
						onOpenSettings={onOpenSettings}
						onPrompt={(prompt) => void sendMessage(prompt)}
						onStop={() => void stop()}
						onApprove={(requestId) => decideApproval(requestId, "approved")}
						onReject={(requestId) => decideApproval(requestId, "rejected")}
						onAnswerQuestion={answerQuestion}
						onPlanDecision={decidePlan}
					/>
				</div>

				<div className="shrink-0 px-6 pb-5">
					<div className="mx-auto w-full max-w-[760px] rounded-xl border border-border bg-surface">
						<textarea
							aria-label="Message Connor"
							placeholder="Ask Connor about this project"
							rows={3}
							value={input}
							disabled={running || loading || !hasApiKey}
							onChange={(event) => setInput(event.target.value)}
							onKeyDown={(event) => {
								if (
									event.key === "Enter" &&
									!event.shiftKey &&
									!event.nativeEvent.isComposing
								) {
									event.preventDefault();
									void sendMessage(input);
								}
							}}
							className="block w-full resize-none bg-transparent px-4 pt-3 pb-2 text-[14px] leading-[1.55] text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-60"
						/>
						<div className="flex items-center justify-between gap-2 px-3 pb-3">
							<div className="flex items-center gap-2">
								<fieldset
									disabled={running}
									className="flex rounded-lg border border-border p-0.5"
								>
									<legend className="sr-only">Mode</legend>
									<button
										type="button"
										aria-pressed={mode === "plan"}
										disabled={running}
										onClick={() => void changeMode("plan")}
										className={
											mode === "plan"
												? "rounded-md bg-foreground/10 px-2.5 py-1 text-[12px] font-medium text-foreground disabled:opacity-70"
												: "rounded-md px-2.5 py-1 text-[12px] text-muted-foreground disabled:opacity-70"
										}
									>
										Plan
									</button>
									<button
										type="button"
										aria-pressed={mode === "act"}
										disabled={running}
										onClick={() => void changeMode("act")}
										className={
											mode === "act"
												? "rounded-md bg-foreground/10 px-2.5 py-1 text-[12px] font-medium text-foreground disabled:opacity-70"
												: "rounded-md px-2.5 py-1 text-[12px] text-muted-foreground disabled:opacity-70"
										}
									>
										{mode === "plan" ? "Switch to Act" : "Act"}
									</button>
								</fieldset>
								<select
									aria-label="Model"
									value={
										selection
											? `${selection.providerId}:${selection.modelId}`
											: ""
									}
									disabled={running || availableModels.length === 0}
									onChange={(event) => {
										const [providerId, modelId] = event.target.value.split(":");
										const provider = availableModels.find(
											(item) => item.providerId === providerId,
										);
										if (provider && modelId) {
											const providerKey = provider.providerId as ProviderId;
											const level = supportsThinkingLevel(providerKey, modelId)
												? (thinkingLevels[`${providerKey}:${modelId}`] ?? "low")
												: undefined;
											setSelection({
												providerId: providerKey,
												modelId,
												...(level ? { thinkingLevel: level } : {}),
											});
										}
									}}
									className="h-8 max-w-[200px] rounded-lg border border-border bg-surface px-2 text-[12px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60"
								>
									{!selection ? (
										<option value="" disabled>
											Select model
										</option>
									) : null}
									{availableModels.map((provider) => (
										<optgroup key={provider.providerId} label={provider.label}>
											{provider.models.map((model) => (
												<option
													key={model.id}
													value={`${provider.providerId}:${model.id}`}
												>
													{model.name}
												</option>
											))}
										</optgroup>
									))}
								</select>
								{selection &&
								supportsThinkingLevel(
									selection.providerId,
									selection.modelId,
								) ? (
									<select
										aria-label="Thinking level"
										title="Thinking level"
										value={selection.thinkingLevel ?? "low"}
										disabled={running}
										onChange={(event) => {
											const level = event.target.value as ThinkingLevel;
											const key = `${selection.providerId}:${selection.modelId}`;
											setThinkingLevels((prev) => ({ ...prev, [key]: level }));
											setSelection({ ...selection, thinkingLevel: level });
										}}
										className="h-8 rounded-lg border border-border bg-surface px-2 text-[12px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60"
									>
										{THINKING_LEVELS.map((level) => (
											<option key={level} value={level}>
												{level[0]?.toUpperCase()}
												{level.slice(1)}
											</option>
										))}
									</select>
								) : null}
							</div>
							{running ? (
								<Button
									size="sm"
									variant="secondary"
									className="px-3.5"
									onClick={() => void stop()}
								>
									Stop
								</Button>
							) : (
								<Button
									size="sm"
									className="px-3.5"
									disabled={loading || !hasApiKey || input.trim().length === 0}
									onClick={() => void sendMessage(input)}
								>
									Send
								</Button>
							)}
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
