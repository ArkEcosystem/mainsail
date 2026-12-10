export interface DialQueue {
	add(ip: string): void;
	dispose(): void;
}
