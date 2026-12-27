import type { RecentProject } from "@shared/api";
import { GitBranch, Plus, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";

const EMPTY_PROMPTS = [
	"Explain this project",
	"Find likely bugs",
	"Plan a new feature",
] as const;

interface WorkspaceScreenProps {
	project: RecentProject;
	onOpenSettings: () => void;
	onNewTask: () => void;
}

export function WorkspaceScreen({
	project,
	onOpenSettings,
	onNewTask,
}: WorkspaceScreenProps) {
	return (
		<div className="flex h-full bg-background">
			<aside className="flex w-[248px] shrink-0 flex-col border-r border-border bg-surface">
				<div className="flex items-center px-4 pt-4 pb-3">
					<span
						className="truncate font-medium text-foreground"
						title={project.path}
					>
						{project.name}
					</span>
				</div>

				<div className="px-3">
					<Button
						variant="secondary"
						className="w-full justify-start"
						onClick={onNewTask}
					>
						<Plus className="size-4" aria-hidden />
						New task
					</Button>
				</div>

				<nav aria-label="Sessions" className="mt-4 flex-1 overflow-y-auto px-3">
					<p className="px-1 py-2 text-[13px] text-muted-foreground">
						No sessions yet.
					</p>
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

			<div className="flex min-w-0 flex-1 flex-col">
				<header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-border px-5">
					<h1 className="truncate font-medium text-foreground">New task</h1>
					<span className="flex shrink-0 items-center gap-1.5 text-[12px] text-muted-foreground">
						<GitBranch className="size-3.5" aria-hidden />
						Not connected
					</span>
				</header>

				<div className="flex-1 overflow-y-auto">
					<div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col items-center justify-center px-6 py-10">
						<h2 className="text-center text-[20px] font-semibold tracking-[-0.02em] text-foreground">
							What are we working on?
						</h2>
						<div className="mt-5 flex flex-wrap justify-center gap-2">
							{EMPTY_PROMPTS.map((prompt) => (
								<button
									key={prompt}
									type="button"
									disabled
									className="rounded-lg border border-border bg-surface px-3.5 py-2 text-[13px] text-foreground transition-colors duration-150 hover:border-foreground/25 disabled:pointer-events-none disabled:opacity-70"
								>
									{prompt}
								</button>
							))}
						</div>
					</div>
				</div>

				<div className="shrink-0 px-6 pb-5">
					<div className="mx-auto w-full max-w-[760px] rounded-xl border border-border bg-surface">
						<textarea
							aria-label="Message Connor"
							placeholder="Ask Connor about this project"
							rows={3}
							disabled
							className="block w-full resize-none bg-transparent px-4 pt-3 pb-2 text-[14px] leading-[1.55] text-foreground placeholder:text-muted-foreground focus:outline-none disabled:opacity-70"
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
								<button
									type="button"
									disabled
									aria-label="Model"
									className="rounded-lg border border-border px-2.5 py-1.5 text-[12px] text-muted-foreground disabled:opacity-70"
								>
									Select model
								</button>
							</div>
							<Button size="sm" disabled className="px-3.5">
								Send
							</Button>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}
