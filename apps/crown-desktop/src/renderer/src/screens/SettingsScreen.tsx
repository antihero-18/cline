import type { AppInfo, ThemePreference, ThemeState } from "@shared/api";
import { CROWN_PROVIDERS } from "@shared/providers";
import { ArrowLeft, GitBranch, Monitor, Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

const THEME_OPTIONS: ReadonlyArray<{
	value: ThemePreference;
	label: string;
	icon: typeof Monitor;
}> = [
	{ value: "system", label: "System", icon: Monitor },
	{ value: "light", label: "Light", icon: Sun },
	{ value: "dark", label: "Dark", icon: Moon },
];

interface SettingsScreenProps {
	appInfo: AppInfo;
	theme: ThemeState;
	error: string | null;
	onThemeChange: (preference: ThemePreference) => void;
	onBack: () => void;
}

export function SettingsScreen({
	appInfo,
	theme,
	error,
	onThemeChange,
	onBack,
}: SettingsScreenProps) {
	return (
		<div className="flex h-full flex-col bg-background">
			<header className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-3">
				<Button
					variant="ghost"
					size="icon"
					aria-label="Back"
					title="Back"
					onClick={onBack}
				>
					<ArrowLeft className="size-4" aria-hidden />
				</Button>
				<h1 className="font-medium text-foreground">Settings</h1>
			</header>

			<main className="flex-1 overflow-y-auto">
				<div className="mx-auto flex w-full max-w-[760px] flex-col gap-10 px-6 py-8">
					<section aria-labelledby="models-heading">
						<h2
							id="models-heading"
							className="text-[15px] font-semibold text-foreground"
						>
							Models
						</h2>
						<p className="mt-1 text-muted-foreground">
							Add an API key to start.
						</p>
						<ul className="mt-4 divide-y divide-border rounded-xl border border-border bg-surface">
							{CROWN_PROVIDERS.map((provider) => (
								<li
									key={provider.id}
									className="flex items-center justify-between gap-4 px-4 py-3"
								>
									<span className="font-medium text-foreground">
										{provider.label}
									</span>
									<span className="text-[12px] text-muted-foreground">
										Not set
									</span>
								</li>
							))}
						</ul>
					</section>

					<section aria-labelledby="github-heading">
						<h2
							id="github-heading"
							className="text-[15px] font-semibold text-foreground"
						>
							GitHub
						</h2>
						<div className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-border bg-surface px-4 py-3">
							<div className="flex min-w-0 items-center gap-3">
								<GitBranch
									className="size-4 shrink-0 text-muted-foreground"
									aria-hidden
								/>
								<div className="min-w-0">
									<p className="font-medium text-foreground">Not connected</p>
									<p className="text-[12px] text-muted-foreground">
										Sign in to let Connor read your repositories.
									</p>
								</div>
							</div>
							<Button variant="secondary" size="sm" disabled>
								Sign in
							</Button>
						</div>
					</section>

					<section aria-labelledby="appearance-heading">
						<h2
							id="appearance-heading"
							className="text-[15px] font-semibold text-foreground"
						>
							Appearance
						</h2>
						<fieldset className="mt-4">
							<legend className="sr-only">Theme</legend>
							<div className="grid grid-cols-3 gap-2">
								{THEME_OPTIONS.map((option) => {
									const Icon = option.icon;
									const checked = theme.preference === option.value;
									return (
										<label
											key={option.value}
											className={cn(
												"flex cursor-pointer items-center gap-2 rounded-lg border bg-surface px-3 py-2.5 text-foreground transition-colors duration-150",
												checked
													? "border-foreground"
													: "border-border hover:border-foreground/25",
											)}
										>
											<input
												type="radio"
												name="theme"
												value={option.value}
												checked={checked}
												onChange={() => onThemeChange(option.value)}
												className="sr-only peer"
											/>
											<Icon
												className="size-4 text-muted-foreground peer-checked:text-foreground"
												aria-hidden
											/>
											<span className="text-[13px] font-medium">
												{option.label}
											</span>
										</label>
									);
								})}
							</div>
						</fieldset>
						{error ? (
							<p role="alert" className="mt-3 text-[13px] text-danger">
								{error}
							</p>
						) : null}
					</section>

					<section aria-labelledby="about-heading">
						<h2
							id="about-heading"
							className="text-[15px] font-semibold text-foreground"
						>
							About
						</h2>
						<dl className="mt-4 divide-y divide-border rounded-xl border border-border bg-surface text-[13px]">
							<div className="flex items-center justify-between gap-4 px-4 py-3">
								<dt className="text-muted-foreground">Version</dt>
								<dd className="font-mono text-[12px] text-foreground">
									{appInfo.version}
								</dd>
							</div>
							<div className="flex items-center justify-between gap-4 px-4 py-3">
								<dt className="text-muted-foreground">Engine</dt>
								<dd className="text-foreground">Built on Cline (Apache 2.0)</dd>
							</div>
							<div className="flex items-center justify-between gap-4 px-4 py-3">
								<dt className="text-muted-foreground">License</dt>
								<dd>
									<a
										href="https://www.apache.org/licenses/LICENSE-2.0"
										target="_blank"
										rel="noreferrer"
										className="text-foreground underline decoration-border underline-offset-4 transition-colors duration-150 hover:decoration-foreground"
									>
										Apache 2.0
									</a>
								</dd>
							</div>
						</dl>
					</section>
				</div>
			</main>
		</div>
	);
}
