import type {
	ChatMessage,
	ChatToolActivity,
	ChatTurnModel,
	ModelSelection,
	ProjectSession,
	ProviderKeyStatus,
	ProviderModels,
	RecentProject,
} from "@shared/api";
import { engineEventSchemas } from "@shared/ipc";
import { GitBranch, Menu } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatTranscript } from "@/components/ChatTranscript";
import { Button } from "@/components/ui/button";
import { WorkspaceSidebar } from "@/components/WorkspaceSidebar";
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
	const [input, setInput] = useState("");
	const [running, setRunning] = useState(false);
	const [loading, setLoading] = useState(true);
	const [loadingSession, setLoadingSession] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [sidebarOpen, setSidebarOpen] = useState(false);

	const activeSessionRef = useRef<string | null>(null);
	const streamingIdRef = useRef<string | null>(null);
	const stopRequestedRef = useRef(false);
	const scrollRef = useRef<HTMLDivElement>(null);
	const nearBottomRef = useRef(true);
	const lastSignalRef = useRef(newTaskSignal);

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
		activeSessionRef.current = null;
		streamingIdRef.current = null;
		stopRequestedRef.current = false;
		setActiveSessionId(null);
		setMessages([]);
		setInput("");
		setError(null);
		setSidebarOpen(false);
	}, [running]);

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

			if (type === "error") {
				if (sessionId && sessionId !== activeSessionRef.current) return;
				setError(String(data.message ?? "Connor hit an error."));
				return;
			}

			if (type === "turnFinished") {
				if (sessionId !== activeSessionRef.current) return;
				setRunning(false);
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
			setMessages((prev) => [
				...prev,
				{ id: `user-${Date.now()}`, role: "user", text },
				{ id: streamId, role: "assistant", text: "", tools: [] },
			]);
			try {
				let sessionId = activeSessionRef.current;
				if (!sessionId) {
					const started = await window.crown.startSession(
						project.path,
						selection,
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
		[running, hasApiKey, selection, project.path, refreshSessions],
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
		}
	}, []);

	const openSession = useCallback(
		async (sessionId: string) => {
			if (running) return;
			setSidebarOpen(false);
			activeSessionRef.current = sessionId;
			streamingIdRef.current = null;
			nearBottomRef.current = true;
			setActiveSessionId(sessionId);
			setError(null);
			setLoadingSession(true);
			try {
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
		[running],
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
					<span className="flex shrink-0 items-center gap-1.5 text-[12px] text-muted-foreground">
						<GitBranch className="size-3.5" aria-hidden />
						Not connected
					</span>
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
						onOpenSettings={onOpenSettings}
						onPrompt={(prompt) => void sendMessage(prompt)}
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
								<fieldset className="flex rounded-lg border border-border p-0.5">
									<legend className="sr-only">Mode</legend>
									<button
										type="button"
										disabled
										className="rounded-md bg-foreground/10 px-2.5 py-1 text-[12px] font-medium text-foreground disabled:opacity-70"
									>
										Plan
									</button>
									<button
										type="button"
										disabled
										className="rounded-md px-2.5 py-1 text-[12px] text-muted-foreground disabled:opacity-70"
									>
										Act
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
											setSelection({
												providerId: provider.providerId,
												modelId,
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
