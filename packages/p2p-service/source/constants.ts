export const constants = {
	CHECK_HEADER_DELAY: 2000,

	// What a peer charges against its get-blocks budget per block, on top of the block's transaction
	// payload. Mirrors PER_COMMIT_OVERHEAD_BYTES of get_commits_by_block_range in packages/evm/core/src/db.rs;
	// the block downloader uses it to tell a full response from a withheld one.
	COMMIT_BUDGET_OVERHEAD: 1024,

	// Known peers (seeds and active ones that lost their connection) are redialed from the service loop:
	// not again within this time, and forgotten after MAX_DIAL_ATTEMPTS dials that did not make them
	// active.
	DIAL_SPACING: 10_000,

	// A peer whose download failed is not asked for blocks, messages or a proposal for this long. A
	// failed download is retried with another peer at once; without the pause the retry could return to
	// a peer that fails the same way straight away, and such peers could pass a download back and forth
	// without the node ever getting to anything else. Every further failure doubles the pause, up to
	// FAILED_DOWNLOAD_COOLDOWN_MAX: a peer that takes a request and never answers costs the node the
	// request timeout each time, and it may connect again at once.
	FAILED_DOWNLOAD_COOLDOWN: 1000,
	FAILED_DOWNLOAD_COOLDOWN_MAX: 300_000,

	// A known peer that is given up is kept aside for this long and handed back, as it was, if its address
	// turns up again. A peer takes what we know of it along when it is forgotten, its failed downloads
	// above all, and it can have itself forgotten: it only has to refuse our dial. Not shorter than
	// FAILED_DOWNLOAD_COOLDOWN_MAX, so that staying away until we forget is no shorter than the pause.
	FORGOTTEN_PEER_RETENTION: 300_000,

	// A peer whose header we last received this many block times ago is asked for its status, this many
	// peers per turn of the service loop. On a live network no header gets that old: every exchange with
	// a peer carries one, and there are several per block.
	HEADER_REFRESH_BATCH: 5,
	HEADER_STALE_AFTER_BLOCKS: 2,

	// What one answer to getApiNodes may hold. The directory itself lives in @mainsail/p2p-api-nodes;
	// these are the limits of the route, which every node serves.
	MAX_API_NODE_URL_LENGTH: 2048,
	MAX_API_NODES_GET_API_NODES: 100,

	// New addresses, learned from other peers, are dialed this many at a time; further ones wait, and
	// are dropped once this many wait. A peer's list of dead addresses thus keeps the dialers busy for a
	// bounded time and never holds up the caller.
	MAX_CONCURRENT_DIALS: 8,

	MAX_DIAL_ATTEMPTS: 5,

	MAX_DOWNLOAD_BLOCKS: 400, // maximum number of blocks we can download at once
	MAX_DOWNLOAD_BLOCKS_JOBS: 10, // maximum number of blocks jobs

	MAX_PEERS_GET_PEERS: 500,

	MAX_QUEUED_DIALS: 100,

	// A node with fewer peers than it wants goes back to its seeds and asks its peers for theirs, not more
	// often than this.
	MIN_PEERS_CHECK_INTERVAL: 60_000,

	// Per-block framing cost of one protobuf `repeated bytes` entry: 1 tag byte + up to a 4-byte length
	// varint. The get-blocks route adds this per block when budgeting the response against the route's
	// response limit.
	PROTO_BLOCK_OVERHEAD: 5,
	// Reserve for the fixed per-response framing (frame header + protobuf `headers` field); generous for
	// what the frame takes.
	RESPONSE_ENVELOPE_RESERVE: 512,

	// The check that a peer's transaction pool API answers, made before the peer is accepted: the longest
	// the request may take and the most its answer may hold.
	TRANSACTION_POOL_MAX_RESPONSE_BYTES: 16 * 1024,
	TRANSACTION_POOL_REQUEST_TIMEOUT: 5000,
};
