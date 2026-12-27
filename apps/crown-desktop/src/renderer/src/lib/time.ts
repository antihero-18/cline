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
