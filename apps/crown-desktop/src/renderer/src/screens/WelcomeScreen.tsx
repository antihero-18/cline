import type { RecentProject } from "@shared/api";
import { FolderOpen, Settings } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatLastOpened } from "@/lib/time";

interface WelcomeScreenProps {
	recents: RecentProject[];
	error: string | null;
	onOpenFolder: () => void;
	onOpenRecent: (path: string) => void;
	onOpenSettings: () => void;
}

export function WelcomeScreen({
	recents,
	error,
	onOpenFolder,
	onOpenRecent,
	onOpenSettings,
}: WelcomeScreenProps) {
	return (
		<div className="flex h-full flex-col overflow-y-auto bg-background">
			<header className="flex shrink-0 justify-end p-3">
				<Button
					variant="ghost"
					size="icon"
					aria-label="Settings"
					title="Settings"
					onClick={onOpenSettings}
				>
					<Settings className="size-4" aria-hidden />
				</Button>
			</header>

			<main className="flex flex-1 flex-col items-center justify-center px-6 pb-16">
				<div className="flex w-full max-w-[440px] flex-col items-center text-center">
					<h1 className="text-[32px] leading-none font-semibold tracking-[-0.03em] text-foreground">
						Crown
					</h1>
					<p className="mt-3 text-[14px] text-muted-foreground">
						Open a folder to start.
					</p>
					<Button className="mt-8 h-10 px-5" onClick={onOpenFolder}>
						<FolderOpen className="size-4" aria-hidden />
						Open folder
					</Button>
					{error ? (
						<p role="alert" className="mt-4 text-[13px] text-danger">
							{error}
						</p>
					) : null}
				</div>

				{recents.length > 0 ? (
					<section
						aria-label="Recent projects"
						className="mt-12 w-full max-w-[560px]"
					>
						<h2 className="px-3 text-[12px] font-medium text-muted-foreground">
							Recent projects
						</h2>
						<ul className="mt-2 flex flex-col gap-1">
							{recents.map((recent) => (
								<li key={recent.path}>
									<button
										type="button"
										onClick={() => onOpenRecent(recent.path)}
										className="flex w-full items-baseline justify-between gap-4 rounded-lg border border-transparent px-3 py-2.5 text-left transition-colors duration-150 hover:border-border hover:bg-surface"
									>
										<span className="min-w-0">
											<span className="block truncate font-medium text-foreground">
												{recent.name}
											</span>
											<span className="block truncate font-mono text-[12px] text-muted-foreground">
												{recent.path}
											</span>
										</span>
										<span className="shrink-0 text-[12px] text-muted-foreground">
											{formatLastOpened(recent.lastOpenedAt)}
										</span>
									</button>
								</li>
							))}
						</ul>
					</section>
				) : null}
			</main>
		</div>
	);
}
