import type { ChatApproval } from "@shared/api";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import { type ApprovalBody, approvalBody, approvalTitle } from "@/lib/approval";
import { cn } from "@/lib/cn";

interface ApprovalCardProps {
	approval: ChatApproval;
	folder: string;
	onApprove: (requestId: string) => Promise<void> | void;
	onReject: (requestId: string) => Promise<void> | void;
}

function monospaceBlock(children: ReactNode) {
	return (
		<div className="mt-2 max-h-64 overflow-auto rounded-md border border-border bg-background px-3 py-2 font-mono text-[12px] leading-[1.5]">
			{children}
		</div>
	);
}

function Body({ body }: { body: ApprovalBody }) {
	if (body.kind === "commands") {
		return monospaceBlock(
			<>
				{body.commands.map((command, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: repeated commands are identical text
						key={index}
						className="whitespace-pre-wrap break-all text-foreground"
					>
						{command}
					</div>
				))}
				<div className="mt-2 font-sans text-muted-foreground">
					Folder: <span className="break-all font-mono">{body.folder}</span>
				</div>
			</>,
		);
	}
	if (body.kind === "edit") {
		return monospaceBlock(
			<>
				<div className="break-all text-muted-foreground">{body.path}</div>
				{body.insertLine !== undefined ? (
					<div className="text-muted-foreground">
						Insert before line {body.insertLine}
					</div>
				) : null}
				{body.removed.map((line, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: diff lines are plain text
						key={`removed-${index}`}
						className="whitespace-pre-wrap break-all text-danger"
					>
						-{line}
					</div>
				))}
				{body.added.map((line, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: diff lines are plain text
						key={`added-${index}`}
						className="whitespace-pre-wrap break-all text-success"
					>
						+{line}
					</div>
				))}
			</>,
		);
	}
	if (body.kind === "patch") {
		return monospaceBlock(
			<>
				{body.paths.length > 0 ? (
					<div className="break-all text-muted-foreground">
						{body.paths.join(", ")}
					</div>
				) : null}
				{body.lines.map((line, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: patch lines are plain text
						key={`patch-${index}`}
						className={cn(
							"whitespace-pre-wrap break-all",
							line.kind === "added"
								? "text-success"
								: line.kind === "removed"
									? "text-danger"
									: line.kind === "header"
										? "text-muted-foreground"
										: "text-foreground",
						)}
					>
						{line.text}
					</div>
				))}
			</>,
		);
	}
	if (body.kind === "web") {
		return monospaceBlock(
			body.requests.map((request, index) => (
				<div
					// biome-ignore lint/suspicious/noArrayIndexKey: request list is plain data
					key={index}
					className={index > 0 ? "mt-2" : undefined}
				>
					<div className="break-all text-foreground">{request.url}</div>
					<div className="font-sans text-muted-foreground">
						{request.prompt}
					</div>
				</div>
			)),
		);
	}
	return monospaceBlock(
		<>
			<div className="break-all text-muted-foreground">{body.toolName}</div>
			<pre className="whitespace-pre-wrap break-all text-foreground">
				{body.args}
			</pre>
		</>,
	);
}

export function ApprovalCard({
	approval,
	folder,
	onApprove,
	onReject,
}: ApprovalCardProps) {
	const [submitting, setSubmitting] = useState(false);

	if (approval.decision) {
		return (
			<p
				className={cn(
					"text-[12px]",
					approval.decision === "approved"
						? "text-success"
						: "text-muted-foreground",
				)}
			>
				{approval.decision === "approved" ? "Approved" : "Rejected"}
			</p>
		);
	}

	const title = approvalTitle(approval.toolName);
	const body = approvalBody(approval.toolName, approval.input, folder);
	const decide = async (
		action: (requestId: string) => Promise<void> | void,
	) => {
		if (submitting) return;
		setSubmitting(true);
		try {
			await action(approval.requestId);
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<fieldset
			aria-label={title}
			className="rounded-lg border border-border bg-surface p-3 text-[13px]"
		>
			<p className="font-medium text-foreground">{title}</p>
			<Body body={body} />
			<div className="mt-3 flex items-center justify-end gap-2">
				<Button
					type="button"
					variant="secondary"
					size="sm"
					disabled={submitting}
					onClick={() => void decide(onReject)}
				>
					Reject
				</Button>
				<Button
					type="button"
					size="sm"
					disabled={submitting}
					onClick={() => void decide(onApprove)}
				>
					Approve
				</Button>
			</div>
		</fieldset>
	);
}
