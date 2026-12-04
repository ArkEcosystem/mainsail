import { constants } from "../../source/constants.js";

// The part of a peer the downloaders use to leave it alone after a failed download, for peers the tests
// build by hand. The state sits on the object itself, so a copy made with a spread is a peer of its own.
export const downloadCooldown = {
	failedDownloadAt: Number.NEGATIVE_INFINITY,
	hasFailedDownloadRecently(this: { failedDownloadAt: number }): boolean {
		return performance.now() - this.failedDownloadAt < constants.FAILED_DOWNLOAD_COOLDOWN;
	},
	recordFailedDownload(this: { failedDownloadAt: number }): void {
		this.failedDownloadAt = performance.now();
	},
};
