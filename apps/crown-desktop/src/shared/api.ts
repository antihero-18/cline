export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export interface ThemeState {
	preference: ThemePreference;
	resolved: ResolvedTheme;
}

export interface RecentProject {
	path: string;
	name: string;
	lastOpenedAt: string;
}

export interface AppInfo {
	version: string;
}

export interface BootstrapState {
	appInfo: AppInfo;
	theme: ThemeState;
	recents: RecentProject[];
}

export interface OpenProjectResult {
	canceled: boolean;
	project?: RecentProject;
	recents: RecentProject[];
}

/** The only API the renderer can call. It never exposes Node, the file system or secrets. */
export interface CrownApi {
	bootstrap(): Promise<BootstrapState>;
	setTheme(preference: ThemePreference): Promise<ThemeState>;
	onThemeChanged(listener: (theme: ThemeState) => void): () => void;
	openProjectDialog(): Promise<OpenProjectResult>;
	openRecentProject(path: string): Promise<OpenProjectResult>;
}
