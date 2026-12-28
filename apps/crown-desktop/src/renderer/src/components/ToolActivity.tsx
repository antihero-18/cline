import type { ChatToolActivity } from "@shared/api";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import { formatToolPayload, formatToolSummary } from "@/lib/tool";

interface ToolActivityProps {
	tool: ChatToolActivity;
}

export function ToolActivity({ tool }: ToolActivityProps) {
	const summary = formatToolSummary(tool);
	const detail = [
		tool.input !== undefined && tool.input !== null
			? `Input\n${formatToolPayload(tool.input)}`
			: "",
		tool.output !== undefined && tool.output !== null
			? `Result\n${formatToolPayload(tool.output)}`
			: "",
	]
		.filter(Boolean)
		.join("\n\n");

	return (
		<details className="group rounded-lg border border-border bg-surface text-[13px]">
			<summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-muted-foreground [&::-webkit-details-marker]:hidden">
				<ChevronRight
					className="size-3.5 shrink-0 transition-transform duration-150 group-open:rotate-90"
					aria-hidden
				/>
				<span
					className={cn(
						"min-w-0 flex-1 truncate",
						tool.status === "error" ? "text-danger" : "text-foreground",
					)}
					title={summary.replace(/`/g, "")}
				>
					{summary}
				</span>
				{tool.status === "running" ? (
					<span className="shrink-0 text-[12px] text-muted-foreground">
						Running…
					</span>
				) : null}
				{tool.status === "error" ? (
					<span className="shrink-0 text-[12px] text-danger">Failed</span>
				) : null}
			</summary>
			{detail ? (
				<pre className="max-h-64 overflow-auto border-t border-border px-3 py-2 font-mono text-[12px] leading-[1.5] whitespace-pre-wrap break-words text-muted-foreground">
					{detail}
				</pre>
			) : null}
		</details>
	);
}
