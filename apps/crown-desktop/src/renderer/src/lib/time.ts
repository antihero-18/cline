export function formatLastOpened(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) {
		return "";
	}
	const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
	if (minutes < 1) {
		return "Just now";
	}
	if (minutes < 60) {
		return `${minutes}m ago`;
	}
	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		return `${hours}h ago`;
	}
	const days = Math.floor(hours / 24);
	if (days === 1) {
		return "Yesterday";
	}
	if (days < 7) {
		return `${days}d ago`;
	}
	const sameYear = date.getFullYear() === new Date().getFullYear();
	return date.toLocaleDateString("en", {
		month: "short",
		day: "numeric",
		year: sameYear ? undefined : "numeric",
	});
}

export type SessionGroupLabel = "Today" | "Yesterday" | "Earlier";

export interface SessionGroup<T> {
	label: SessionGroupLabel;
	sessions: T[];
}

function startOfDay(date: Date): number {
	return new Date(
		date.getFullYear(),
		date.getMonth(),
		date.getDate(),
	).getTime();
}

/** Groups sessions by their last activity into Today, Yesterday and Earlier. */
export function groupSessionsByDay<
	T extends { updatedAt: string; startedAt: string },
>(sessions: readonly T[]): SessionGroup<T>[] {
	const groups: Record<SessionGroupLabel, T[]> = {
		Today: [],
		Yesterday: [],
		Earlier: [],
	};
	const today = startOfDay(new Date());
	const day = 86_400_000;
	for (const session of sessions) {
		const time = new Date(session.updatedAt || session.startedAt).getTime();
		const start = Number.isNaN(time) ? today : startOfDay(new Date(time));
		const diff = Math.round((today - start) / day);
		if (diff <= 0) {
			groups.Today.push(session);
		} else if (diff === 1) {
			groups.Yesterday.push(session);
		} else {
			groups.Earlier.push(session);
		}
	}
	const order: SessionGroupLabel[] = ["Today", "Yesterday", "Earlier"];
	return order
		.filter((label) => groups[label].length > 0)
		.map((label) => ({ label, sessions: groups[label] }));
}
