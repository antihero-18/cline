import { motion, useReducedMotion } from "motion/react";
import { useId, useState } from "react";
import type { ChatPlanEntry, PlanDecision } from "../../../shared/api";
import { cn } from "../lib/cn";
import {
	hiddenPlanFileCount,
	planActionsDisabled,
	visiblePlanFiles,
} from "../lib/plan";
import { Button } from "./ui/button";

interface PlanCardProps {
	entry: ChatPlanEntry;
	running: boolean;
	folder: string;
	onDecision: (
		planId: string,
		decision: PlanDecision,
		comment?: string,
	) => Promise<boolean> | boolean;
}

type Panel = "reject" | "approve" | "auto" | null;

const DISABLED_BUTTON_CLASS = "cursor-not-allowed opacity-60";

function planLabel(entry: ChatPlanEntry): string {
	if (entry.decision === "reject") return "Rejected";
	if (entry.decision === "approve") return "Approved";
	if (entry.decision === "approve_auto") return "Approved (auto)";
	if (entry.superseded) return "Superseded";
	return "Waiting for review";
}

export function PlanCard({
	entry,
	running,
	folder,
	onDecision,
}: PlanCardProps) {
	const { plan, superseded } = entry;
	const [expanded, setExpanded] = useState(false);
	const [panel, setPanel] = useState<Panel>(null);
	const [comment, setComment] = useState("");
	const [submitting, setSubmitting] = useState(false);
	const headingId = useId();
	const reduceMotion = useReducedMotion();
	const disabled = planActionsDisabled(entry, running) || submitting;
	const disabledButtonClass = cn(disabled && DISABLED_BUTTON_CLASS);
	const files = visiblePlanFiles(plan.files, expanded);
	const hidden = hiddenPlanFileCount(plan.files);
	const decided = Boolean(entry.decision);
	const label = planLabel(entry);

	const openPanel = (next: Exclude<Panel, null>) => {
		if (disabled) return;
		setComment("");
		setPanel((current) => (current === next ? null : next));
	};

	const submit = async (decision: PlanDecision, note?: string) => {
		if (disabled) return;
		setSubmitting(true);
		try {
			const accepted = await onDecision(entry.planId, decision, note);
			if (accepted) {
				setPanel(null);
				setComment("");
			}
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<motion.section
			aria-labelledby={headingId}
			initial={reduceMotion ? false : { opacity: 0, y: 6 }}
			animate={{ opacity: 1, y: 0 }}
			transition={{ duration: 0.2, ease: "easeOut" }}
			className="min-w-0 rounded-xl border border-border bg-surface p-4 text-[13px]"
		>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h2
					id={headingId}
					className="text-[14px] font-semibold text-foreground"
				>
					Plan
				</h2>
				<span
					className={cn(
						"rounded-md border border-border px-2 py-0.5 text-[11px]",
						decided && entry.decision !== "reject"
							? "bg-background text-foreground"
							: "bg-background text-muted-foreground",
					)}
				>
					{label}
				</span>
			</div>

			<div className="mt-3 flex min-w-0 flex-col gap-4">
				<p className="break-words whitespace-pre-wrap text-foreground">
					{plan.summary}
				</p>

				<section aria-label="Steps" className="min-w-0">
					<h3 className="text-[12px] font-medium text-muted-foreground">
						Steps
					</h3>
					<ol className="mt-1.5 list-decimal space-y-1.5 pl-5 text-foreground">
						{plan.steps.map((step, index) => (
							<li
								// biome-ignore lint/suspicious/noArrayIndexKey: plan steps are plain ordered text
								key={index}
								className="break-words whitespace-pre-wrap pl-1"
							>
								{step}
							</li>
						))}
					</ol>
				</section>

				<section aria-label="Files" className="min-w-0">
					<h3 className="text-[12px] font-medium text-muted-foreground">
						Files
					</h3>
					<p className="mt-0.5 text-[12px] text-muted-foreground">
						Creates or changes
					</p>
					{plan.files.length > 0 ? (
						<>
							<ul className="mt-1.5 flex min-w-0 flex-col gap-1 font-mono text-[12px] text-foreground">
								{files.map((file, index) => (
									<li
										// biome-ignore lint/suspicious/noArrayIndexKey: repeated paths are identical text
										key={index}
										className="break-all whitespace-pre-wrap"
									>
										{file}
									</li>
								))}
							</ul>
							{hidden > 0 ? (
								<button
									type="button"
									onClick={() => setExpanded((value) => !value)}
									className="mt-1.5 rounded-sm text-[12px] text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
								>
									{expanded ? "Show fewer" : `Show ${hidden} more`}
								</button>
							) : null}
						</>
					) : (
						<p className="mt-1.5 text-muted-foreground">No files.</p>
					)}
				</section>

				{plan.questions.length > 0 ? (
					<section
						aria-label="Open questions"
						className="min-w-0 rounded-lg border-l-2 border-primary bg-primary/5 px-3 py-2"
					>
						<h3 className="text-[12px] font-medium text-foreground">
							Open questions
						</h3>
						<ul className="mt-1 list-disc space-y-1 pl-4 text-foreground">
							{plan.questions.map((question, index) => (
								<li
									// biome-ignore lint/suspicious/noArrayIndexKey: plan questions are plain text
									key={index}
									className="break-words whitespace-pre-wrap"
								>
									{question}
								</li>
							))}
						</ul>
					</section>
				) : null}

				<section aria-label="How we'll verify" className="min-w-0">
					<h3 className="text-[12px] font-medium text-muted-foreground">
						How we'll verify
					</h3>
					<p className="mt-1 break-words whitespace-pre-wrap text-foreground">
						{plan.verification}
					</p>
				</section>
			</div>

			{!superseded && !decided ? (
				<div className="mt-4 border-t border-border pt-3">
					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							variant="outline"
							size="sm"
							aria-expanded={panel === "reject"}
							aria-disabled={disabled ? "true" : undefined}
							className={cn(
								disabledButtonClass,
								"border-danger/50 text-danger hover:bg-transparent",
							)}
							onClick={() => openPanel("reject")}
						>
							Reject
						</Button>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							aria-expanded={panel === "approve"}
							aria-disabled={disabled ? "true" : undefined}
							className={disabledButtonClass}
							onClick={() => openPanel("approve")}
						>
							Approve with comment
						</Button>
						<Button
							type="button"
							size="sm"
							aria-expanded={panel === "auto"}
							aria-disabled={disabled ? "true" : undefined}
							className={disabledButtonClass}
							onClick={() => openPanel("auto")}
						>
							Approve and switch to auto mode
						</Button>
					</div>

					{panel === "reject" ? (
						<div className="mt-3 rounded-lg border border-border bg-background p-3">
							<label className="block text-[12px] text-muted-foreground">
								Reason (optional)
								<input
									type="text"
									value={comment}
									maxLength={2000}
									onChange={(event) => setComment(event.target.value)}
									placeholder="Tell Connor what to change"
									className="mt-1 block h-8 w-full rounded-md border border-border bg-surface px-2 text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
								/>
							</label>
							<div className="mt-2 flex flex-wrap items-center gap-2">
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={submitting}
									className="border-danger/50 text-danger hover:bg-transparent"
									onClick={() =>
										void submit("reject", comment.trim() || undefined)
									}
								>
									Confirm
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => setPanel(null)}
								>
									Cancel
								</Button>
							</div>
						</div>
					) : null}

					{panel === "approve" ? (
						<div className="mt-3 rounded-lg border border-border bg-background p-3">
							<label className="block text-[12px] text-muted-foreground">
								Comment (optional)
								<input
									type="text"
									value={comment}
									maxLength={2000}
									onChange={(event) => setComment(event.target.value)}
									placeholder="Any notes for Connor"
									className="mt-1 block h-8 w-full rounded-md border border-border bg-surface px-2 text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
								/>
							</label>
							<div className="mt-2 flex flex-wrap items-center gap-2">
								<Button
									type="button"
									size="sm"
									disabled={submitting}
									onClick={() =>
										void submit("approve", comment.trim() || undefined)
									}
								>
									Approve
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => setPanel(null)}
								>
									Cancel
								</Button>
							</div>
						</div>
					) : null}

					{panel === "auto" ? (
						<div className="mt-3 rounded-lg border border-border bg-background p-3">
							<p className="break-words text-[13px] text-foreground">
								Auto-approve file edits inside{" "}
								<span className="break-all font-mono text-[12px]">
									{folder}
								</span>{" "}
								for this session?
							</p>
							<div className="mt-2 flex flex-wrap items-center gap-2">
								<Button
									type="button"
									size="sm"
									disabled={submitting}
									onClick={() => void submit("approve_auto")}
								>
									Confirm
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onClick={() => setPanel(null)}
								>
									Cancel
								</Button>
							</div>
						</div>
					) : null}

					<p className="mt-2 text-[12px] leading-[1.5] text-muted-foreground">
						Auto mode only auto-approves file edits inside this project.
						Commands, network and GitHub still ask.
					</p>
				</div>
			) : null}
		</motion.section>
	);
}
