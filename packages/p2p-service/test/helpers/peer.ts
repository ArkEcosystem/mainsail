import { constants } from "../../source/constants";

// The part of a peer the downloaders use to leave it alone after a failed download, for peers the tests
// build by hand. The state sits on the object itself, so a copy made with a spread is a peer of its own.
export const downloadCooldown = {
	failedDownloadAt: 0,
	hasFailedDownloadRecently(this: { failedDownloadAt: number }): boolean {
		return Date.now() - this.failedDownloadAt < constants.FAILED_DOWNLOAD_COOLDOWN;
	},
	recordFailedDownload(this: { failedDownloadAt: number }): void {
		this.failedDownloadAt = Date.now();
	},
};
