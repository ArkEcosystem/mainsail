import { Units } from "@mainsail/constants";

// The frame: what message.ts puts on the wire.
const frame = {
	// Bytes of a hello in front of its version: the type, the protocol version, the length of the version.
	HELLO_HEADER_LENGTH: 1 + 2 + 1,
	// Longest request path on the wire, in bytes.
	MAX_PATH_LENGTH: 100,
	// Largest payload of a request or of a response; the frame around it is longer, see MAX_FRAME_LENGTH.
	MAX_PAYLOAD: 3 * Units.MEGABYTE,
	// Longest version of its software a peer may name in its hello, in bytes: as much as the one byte
	// that carries its length can say.
	MAX_VERSION_LENGTH: 255,
	// Version of the wire protocol: the frame format in message.ts and the set of route paths. Bump it
	// whenever either changes; a request for an unknown path ends the connection.
	PROTOCOL_VERSION: 2,
	// Bytes of a request in front of its path: the type, the id, the length of the path.
	REQUEST_HEADER_LENGTH: 1 + 4 + 1,
	// Bytes of a response in front of its payload: the type, the id, the status code.
	RESPONSE_HEADER_LENGTH: 1 + 4 + 2,
};

// The sockets: what the server and the dialer take from the network.
const sockets = {
	// Largest frame a socket accepts: the largest payload behind the most a frame puts in front of one, the
	// header of a request and the longest path. A payload a route may carry therefore always fits a frame.
	MAX_FRAME_LENGTH: frame.REQUEST_HEADER_LENGTH + frame.MAX_PATH_LENGTH + frame.MAX_PAYLOAD,
	// TCP sockets the server holds on top of the inbound connections it may have: sockets on their way to
	// the upgrade and ones about to be refused. Beyond it a socket is dropped as it arrives, so that
	// addresses in any number cannot use up the file descriptors of the process. High enough that
	// filling it takes more addresses than filling the inbound connections themselves.
	MAX_PENDING_SOCKETS: 1000,
	// TCP sockets the server holds for one address at a time, upgraded or not; a further one is dropped as
	// it is accepted. An address has one connection, and a dial or two on the way while that one closes
	// or two dials cross.
	MAX_SOCKETS_PER_ADDRESS: 4,
};

// The connection: how long its opening and its closing may take.
const connection = {
	// Time a graceful close waits for the peer's closing handshake before the socket is destroyed; ws
	// itself would wait 30 s, which holds the address in the repository for as long on a dead link.
	CLOSE_TIMEOUT: 2000,
	// How often the server looks for sockets that are over CONNECT_TIMEOUT.
	CONNECT_CHECK_INTERVAL: 1000,
	// Time allowed for the TCP connection and the HTTP upgrade of a socket, in all and not between two
	// signs of life. The dialer holds its attempt to it, the server every socket it accepts.
	CONNECT_TIMEOUT: 5000,
	// Two peers dialing each other at once each refuse the other's socket as a duplicate and both dials
	// fail. A dial refused that way is retried once after a random pause, so one side goes first.
	DIAL_RETRY_MAX_DELAY: 1000,
	DIAL_RETRY_MIN_DELAY: 200,
	// Time allowed for the hello exchange after the socket is open.
	HANDSHAKE_TIMEOUT: 5000,
	// An inbound connection that closes sooner than this after it was accepted has held a slot without
	// becoming a peer, and its address may not connect to us again for SHORT_LIVED_INBOUND_BAN. Longer
	// than the handshake and the verification of a peer take together, which is where such a socket ends.
	MIN_INBOUND_LIFETIME: 30_000,
	SHORT_LIVED_INBOUND_BAN: 60_000,
};

// The heartbeat of an open connection.
const heartbeat = {
	// The dialer pings an open connection this often and fails once a ping waited HEARTBEAT_TIMEOUT for
	// its pong. The acceptor expects a ping at least every HEARTBEAT_TIMEOUT, and no more than
	// HEARTBEAT_MAX_PINGS within one HEARTBEAT_TIMEOUT: twice what a dialer on the beat sends, so pings
	// bunched up by a retransmit pass while a flood does not.
	HEARTBEAT_INTERVAL: 10_000,
	HEARTBEAT_MAX_PINGS: 4,
	HEARTBEAT_TIMEOUT: 20_000,
};

// The requests on an open connection.
const requests = {
	// Requests from one peer that may be in progress at once. Well above what an honest peer sends:
	// consensus posts a few per round and the downloaders request one batch at a time. The same limit
	// applies to what we send; beyond it our own requests wait, up to MAX_QUEUED_REQUESTS of them.
	MAX_QUEUED_REQUESTS: 64,
	MAX_REQUESTS_IN_FLIGHT: 32,
	// Time a request waits for its response before failing, unless the request names its own. A request
	// that times out closes the connection.
	REQUEST_TIMEOUT: 5000,
};

export const constants = {
	...frame,
	...sockets,
	...connection,
	...heartbeat,
	...requests,
};
