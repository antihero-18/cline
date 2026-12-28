import type { ProviderKeyStatus } from "@shared/api";
import { CROWN_PROVIDERS, type ProviderId } from "@shared/providers";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

interface ProviderKeysSectionProps {
	onKeysChanged?: () => void;
}

export function ProviderKeysSection({
	onKeysChanged,
}: ProviderKeysSectionProps) {
	const [statuses, setStatuses] = useState<ProviderKeyStatus[] | null>(null);
	const [values, setValues] = useState<Partial<Record<ProviderId, string>>>({});
	const [busy, setBusy] = useState<ProviderId | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [saved, setSaved] = useState<ProviderId | null>(null);

	useEffect(() => {
		let active = true;
		window.crown
			.listProviderKeys()
			.then((next) => {
				if (active) setStatuses(next);
			})
			.catch(() => {
				if (active) setError("Couldn't load API key status. Try again.");
			});
		return () => {
			active = false;
		};
	}, []);

	const labelFor = (providerId: ProviderId) =>
		CROWN_PROVIDERS.find((provider) => provider.id === providerId)?.label ??
		providerId;

	const hasKey = (providerId: ProviderId) =>
		statuses?.some(
			(status) => status.providerId === providerId && status.hasKey,
		) ?? false;

	const updateStatus = (next: ProviderKeyStatus) => {
		setStatuses((prev) =>
			(prev ?? []).map((status) =>
				status.providerId === next.providerId ? next : status,
			),
		);
	};

	const save = async (providerId: ProviderId) => {
		const value = values[providerId]?.trim() ?? "";
		if (!value) return;
		setBusy(providerId);
		setError(null);
		setSaved(null);
		try {
			const next = await window.crown.saveProviderKey(providerId, value);
			updateStatus(next);
			setValues((prev) => ({ ...prev, [providerId]: "" }));
			setSaved(providerId);
			onKeysChanged?.();
		} catch {
			setError(`Couldn't save the ${labelFor(providerId)} key. Try again.`);
		} finally {
			setBusy(null);
		}
	};

	const remove = async (providerId: ProviderId) => {
		setBusy(providerId);
		setError(null);
		setSaved(null);
		try {
			const next = await window.crown.removeProviderKey(providerId);
			updateStatus(next);
			onKeysChanged?.();
		} catch {
			setError(`Couldn't remove the ${labelFor(providerId)} key. Try again.`);
		} finally {
			setBusy(null);
		}
	};

	return (
		<div>
			<p className="mt-1 text-muted-foreground">
				Keys are stored on this computer in a private file. Crown never shows a
				saved key again.
			</p>
			<ul className="mt-4 divide-y divide-border rounded-xl border border-border bg-surface">
				{CROWN_PROVIDERS.map((provider) => {
					const isSet = hasKey(provider.id);
					const value = values[provider.id] ?? "";
					const providerBusy = busy === provider.id;
					return (
						<li key={provider.id} className="flex flex-col gap-3 px-4 py-3">
							<div className="flex items-center justify-between gap-4">
								<span className="font-medium text-foreground">
									{provider.label}
								</span>
								<span
									className={
										isSet
											? "text-[12px] text-success"
											: "text-[12px] text-muted-foreground"
									}
								>
									{isSet ? "Saved" : "Not set"}
								</span>
							</div>
							<div className="flex flex-wrap items-center gap-2">
								<input
									type="password"
									autoComplete="off"
									spellCheck={false}
									aria-label={`${provider.label} API key`}
									placeholder={
										isSet ? "Enter a new key to replace it" : "Paste API key"
									}
									value={value}
									disabled={providerBusy}
									onChange={(event) => {
										const next = event.target.value;
										setValues((prev) => ({ ...prev, [provider.id]: next }));
										setSaved((current) =>
											current === provider.id ? null : current,
										);
									}}
									onKeyDown={(event) => {
										if (event.key === "Enter") {
											event.preventDefault();
											void save(provider.id);
										}
									}}
									className="h-8 min-w-[220px] flex-1 rounded-lg border border-border bg-background px-3 text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60"
								/>
								<Button
									size="sm"
									disabled={providerBusy || value.trim().length === 0}
									onClick={() => void save(provider.id)}
								>
									Save
								</Button>
								{isSet ? (
									<Button
										size="sm"
										variant="outline"
										disabled={providerBusy}
										onClick={() => void remove(provider.id)}
									>
										Remove
									</Button>
								) : null}
							</div>
							{saved === provider.id ? (
								<output className="block text-[12px] text-success">
									API key saved.
								</output>
							) : null}
						</li>
					);
				})}
			</ul>
			{error ? (
				<p role="alert" className="mt-3 text-[13px] text-danger">
					{error}
				</p>
			) : null}
		</div>
	);
}
