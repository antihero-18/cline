import type {
	AppInfo,
	RecentProject,
	ThemePreference,
	ThemeState,
} from "@shared/api";
import { useCallback, useEffect, useState } from "react";
import { SettingsScreen } from "@/screens/SettingsScreen";
import { WelcomeScreen } from "@/screens/WelcomeScreen";
import { WorkspaceScreen } from "@/screens/WorkspaceScreen";

type View = "welcome" | "workspace" | "settings";

function applyTheme(resolved: ThemeState["resolved"]): void {
	document.documentElement.dataset.theme = resolved;
}

export default function App() {
	const [ready, setReady] = useState(false);
	const [view, setView] = useState<View>("welcome");
	const [project, setProject] = useState<RecentProject | null>(null);
	const [recents, setRecents] = useState<RecentProject[]>([]);
	const [theme, setTheme] = useState<ThemeState>({
		preference: "dark",
		resolved: "dark",
	});
	const [appInfo, setAppInfo] = useState<AppInfo>({ version: "" });
	const [error, setError] = useState<string | null>(null);
	const [newTaskSignal, setNewTaskSignal] = useState(0);

	useEffect(() => {
		let active = true;
		const unsubscribe = window.crown.onThemeChanged((next) => {
			setTheme(next);
			applyTheme(next.resolved);
		});
		window.crown
			.bootstrap()
			.then((state) => {
				if (!active) return;
				setAppInfo(state.appInfo);
				setTheme(state.theme);
				setRecents(state.recents);
				applyTheme(state.theme.resolved);
				setReady(true);
			})
			.catch(() => {
				if (active)
					setError("Crown could not load its settings. Restart the app.");
			});
		return () => {
			active = false;
			unsubscribe();
		};
	}, []);

	const openFolder = useCallback(async () => {
		setError(null);
		try {
			const result = await window.crown.openProjectDialog();
			setRecents(result.recents);
			if (!result.canceled && result.project) {
				setProject(result.project);
				setView("workspace");
			}
		} catch {
			setError("Couldn't open the folder picker. Try again.");
		}
	}, []);

	const openRecent = useCallback(async (path: string) => {
		setError(null);
		try {
			const result = await window.crown.openRecentProject(path);
			setRecents(result.recents);
			if (result.project) {
				setProject(result.project);
				setView("workspace");
			}
		} catch {
			setError("Couldn't open that folder. It may have moved or been deleted.");
		}
	}, []);

	const openSettings = useCallback(() => {
		if (view === "workspace" || view === "welcome") {
			setView("settings");
		}
	}, [view]);

	const closeSettings = useCallback(() => {
		setView(project ? "workspace" : "welcome");
	}, [project]);

	const changeTheme = useCallback(async (preference: ThemePreference) => {
		setError(null);
		try {
			const next = await window.crown.setTheme(preference);
			setTheme(next);
			applyTheme(next.resolved);
		} catch {
			setError("Couldn't save the theme. Try again.");
		}
	}, []);

	const newTask = useCallback(() => {
		setNewTaskSignal((value) => value + 1);
		setView("workspace");
	}, []);

	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			const mod = event.metaKey || event.ctrlKey;
			if (mod && event.key.toLowerCase() === "o" && view !== "settings") {
				event.preventDefault();
				void openFolder();
			} else if (mod && event.key.toLowerCase() === "n" && project) {
				event.preventDefault();
				newTask();
			} else if (event.key === "Escape" && view === "settings") {
				event.preventDefault();
				closeSettings();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [view, project, openFolder, newTask, closeSettings]);

	if (!ready) {
		return <div className="h-full bg-background" />;
	}

	if (view === "settings") {
		return (
			<SettingsScreen
				appInfo={appInfo}
				theme={theme}
				error={error}
				onThemeChange={changeTheme}
				onBack={closeSettings}
			/>
		);
	}

	if (view === "workspace" && project) {
		return (
			<WorkspaceScreen
				key={project.path}
				project={project}
				newTaskSignal={newTaskSignal}
				onOpenSettings={openSettings}
			/>
		);
	}

	return (
		<WelcomeScreen
			recents={recents}
			error={error}
			onOpenFolder={openFolder}
			onOpenRecent={openRecent}
			onOpenSettings={openSettings}
		/>
	);
}
