import { app, session, shell } from "electron";

export function isSafeExternalUrl(url: string): boolean {
	try {
		return new URL(url).protocol === "https:";
	} catch {
		return false;
	}
}

/** Deny all browser permissions. Crown does not use camera, microphone, geolocation or notifications. */
export function lockDownSession(): void {
	const ses = session.defaultSession;
	ses.setPermissionRequestHandler((_webContents, _permission, callback) =>
		callback(false),
	);
	ses.setPermissionCheckHandler(() => false);
}

/** Block in-app navigation and webviews. Open https links in the system browser. */
export function guardWebContents(): void {
	app.on("web-contents-created", (_event, contents) => {
		contents.setWindowOpenHandler(({ url }) => {
			if (isSafeExternalUrl(url)) {
				void shell.openExternal(url);
			}
			return { action: "deny" };
		});

		contents.on("will-navigate", (event, url) => {
			if (url !== contents.getURL()) {
				event.preventDefault();
				if (isSafeExternalUrl(url)) {
					void shell.openExternal(url);
				}
			}
		});

		contents.on("will-redirect", (event, url) => {
			event.preventDefault();
			if (isSafeExternalUrl(url)) {
				void shell.openExternal(url);
			}
		});

		contents.on("will-attach-webview", (event) => {
			event.preventDefault();
		});
	});
}
