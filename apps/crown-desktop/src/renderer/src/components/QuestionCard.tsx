import type { ChatQuestion } from "@shared/api";
import { useState } from "react";
import { Button } from "@/components/ui/button";

interface QuestionCardProps {
	question: ChatQuestion;
	onAnswer: (requestId: string, answer: string) => Promise<void> | void;
}

export function QuestionCard({ question, onAnswer }: QuestionCardProps) {
	const [text, setText] = useState("");
	const [submitting, setSubmitting] = useState(false);

	if (question.answer !== undefined) {
		return (
			<div className="rounded-lg border border-border bg-surface px-3 py-2 text-[13px]">
				<p className="text-muted-foreground">Connor asked</p>
				<p className="text-foreground">{question.question}</p>
				<p className="mt-1 text-muted-foreground">
					Answered: <span className="text-foreground">{question.answer}</span>
				</p>
			</div>
		);
	}

	const answer = async (value: string) => {
		const trimmed = value.trim();
		if (!trimmed || submitting) return;
		setSubmitting(true);
		try {
			await onAnswer(question.requestId, trimmed);
			setText("");
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<fieldset
			aria-label="Connor has a question"
			className="rounded-lg border border-border bg-surface p-3 text-[13px]"
		>
			<p className="font-medium text-foreground">Connor has a question</p>
			<p className="mt-1 text-foreground">{question.question}</p>
			{question.options && question.options.length > 0 ? (
				<div className="mt-2 flex flex-wrap gap-2">
					{question.options.map((option) => (
						<Button
							key={option}
							type="button"
							variant="secondary"
							size="sm"
							disabled={submitting}
							onClick={() => void answer(option)}
						>
							{option}
						</Button>
					))}
				</div>
			) : null}
			<form
				className="mt-2 flex gap-2"
				onSubmit={(event) => {
					event.preventDefault();
					void answer(text);
				}}
			>
				<input
					aria-label="Your answer"
					value={text}
					onChange={(event) => setText(event.target.value)}
					disabled={submitting}
					placeholder="Type an answer"
					className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
				/>
				<Button type="submit" size="sm" disabled={submitting || !text.trim()}>
					Send answer
				</Button>
			</form>
		</fieldset>
	);
}
