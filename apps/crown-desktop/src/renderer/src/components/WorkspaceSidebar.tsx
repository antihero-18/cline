import type { ProjectSession } from "@shared/api";
import { Plus, Settings, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { groupSessionsByDay } from "@/lib/time";

interface WorkspaceSidebarProps {
	projectName: string;
	projectPath: string;
	sessions: ProjectSession[];
	activeSessionId: string | null;
	busy: boolean;
	onSelectSession: (sessionId: string) => void;
	onNewTask: () => void;
	onOpenSettings: () => void;
	onClose?: () => void;
}

export function WorkspaceSidebar({
	projectName,
	projectPath,
	sessions,
	activeSessionId,
	busy,
	onSelectSession,
	onNewTask,
	onOpenSettings,
	onClose,
}: WorkspaceSidebarProps) {
	const groups = groupSessionsByDay(sessions);

	return (
		<aside className="flex h-full w-full flex-col border-r border-border bg-surface">
			<div className="flex items-center justify-between gap-2 px-4 pt-4 pb-3">
				<span
					className="truncate font-medium text-foreground"
					title={projectPath}
				>
					{projectName}
				</span>
				{onClose ? (
					<Button
						variant="ghost"
						size="icon"
						aria-label="Close sidebar"
						title="Close sidebar"
						onClick={onClose}
					>
						<X className="size-4" aria-hidden />
					</Button>
				) : null}
			</div>

			<div className="px-3">
				<Button
					variant="secondary"
					className="w-full justify-start"
					onClick={onNewTask}
					disabled={busy}
				>
					<Plus className="size-4" aria-hidden />
					New task
				</Button>
			</div>

			<nav
				aria-label="Sessions"
				className="mt-4 flex-1 overflow-y-auto px-3 pb-3"
			>
				{sessions.length === 0 ? (
					<p className="px-1 py-2 text-[13px] text-muted-foreground">
						No sessions yet.
					</p>
				) : (
					<div className="flex flex-col gap-4">
						{groups.map((group) => (
							<div key={group.label}>
								<h2 className="px-1 pb-1 text-[12px] font-medium text-muted-foreground">
									{group.label}
								</h2>
								<ul className="flex flex-col gap-0.5">
									{group.sessions.map((session) => {
										const active = session.sessionId === activeSessionId;
										return (
											<li key={session.sessionId}>
												<button
													type="button"
													disabled={busy}
													aria-current={active ? "true" : undefined}
													onClick={() => onSelectSession(session.sessionId)}
													title={session.title}
													className={cn(
														"block w-full truncate rounded-md px-2 py-1.5 text-left text-[13px] transition-colors duration-150 disabled:pointer-events-none disabled:opacity-60",
														active
															? "bg-foreground/10 text-foreground"
															: "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
													)}
												>
													{session.title}
												</button>
											</li>
										);
									})}
								</ul>
							</div>
						))}
					</div>
				)}
			</nav>

			<div className="border-t border-border p-2">
				<Button
					variant="ghost"
					className="w-full justify-start"
					onClick={onOpenSettings}
				>
					<Settings className="size-4" aria-hidden />
					Settings
				</Button>
			</div>
		</aside>
	);
}
