import type { CrownApi } from "@shared/api";

declare global {
	interface Window {
		crown: CrownApi;
	}
}
