import { constants } from "../../source/constants.js";

// The part of a peer the downloaders use to leave it alone after a failed download, for peers the tests
// build by hand. The state sits on the object itself, so a copy made with a spread is a peer of its own.
type Cooldown = { failedDownloadAt: number; failedDownloads: number };

export const downloadCooldown = {
	failedDownloadAt: Number.NEGATIVE_INFINITY,
	failedDownloads: 0,
	hasFailedDownloadRecently(this: Cooldown): boolean {
		const cooldown = Math.min(
			constants.FAILED_DOWNLOAD_COOLDOWN * 2 ** (this.failedDownloads - 1),
			constants.FAILED_DOWNLOAD_COOLDOWN_MAX,
		);

		return performance.now() - this.failedDownloadAt < cooldown;
	},
	recordFailedDownload(this: Cooldown): void {
		this.failedDownloads++;
		this.failedDownloadAt = performance.now();
	},
};
