export interface Seeds {
	load(): Promise<void>;
	all(): string[];
	isSeed(ip: string): boolean;
}
