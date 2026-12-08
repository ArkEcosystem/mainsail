import base from "nock";

export const nock: {
	activate: typeof base.activate;
	cleanAll: typeof base.cleanAll;
	disableNetConnect: typeof base.disableNetConnect;
	enableNetConnect: typeof base.enableNetConnect;
	fake: (basePath?: string | RegExp, options?: base.Options) => base.Scope;
	restore: typeof base.restore;
} = {
	// Puts the interception of HTTP back after `restore`.
	activate: base.activate,
	cleanAll: base.cleanAll,
	disableNetConnect: base.disableNetConnect,
	enableNetConnect: base.enableNetConnect,
	fake: (basePath, options) => base(basePath ?? /.+/, options),
	// Takes the interception of HTTP away altogether. While it is in place every outgoing HTTP socket is a
	// stand-in, also one that is let through to the network, and a stand-in does not behave like a socket
	// in everything (pausing it does not stop it from reading). For tests that are about real sockets.
	restore: base.restore,
};
