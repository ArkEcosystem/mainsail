// Which side opened a connection of the p2p transport.
export enum Direction {
	Inbound = "inbound",
	Outbound = "outbound",
}

export enum ConnectionState {
	Handshaking = "handshaking",
	Open = "open",
	Closing = "closing",
	Closed = "closed",
}

export enum ListenerState {
	Stopped = "stopped",
	Listening = "listening",
	Stopping = "stopping",
}

// Why a connection of the p2p transport closed, was refused, or a request on it failed.
export enum CloseReason {
	LocalClose = "localClose",
	RemoteClose = "remoteClose",
	HandshakeTimeout = "handshakeTimeout",
	HeartbeatTimeout = "heartbeatTimeout",
	VersionMismatch = "versionMismatch",
	ProtocolError = "protocolError",
	PayloadTooLarge = "payloadTooLarge",
	SocketError = "socketError",
	RequestTimeout = "requestTimeout",
	RequestQueueFull = "requestQueueFull",
	NotOpen = "notOpen",
	Rejected = "rejected",
	Banned = "banned",
	DuplicatePeer = "duplicatePeer",
	Full = "full",
	Shutdown = "shutdown",
}
