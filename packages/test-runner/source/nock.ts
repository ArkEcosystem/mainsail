import base from "nock";

export const nock: {
	activate: typeof base.activate;
	cleanAll: typeof base.cleanAll;
	disableNetConnect: typeof base.disableNetConnect;
	enableNetConnect: typeof base.enableNetConnect;
	fake: (basePath?: string | RegExp, options?: base.Options) => base.Scope;
	restore: typeof base.restore;
} = {
	activate: base.activate,
	cleanAll: base.cleanAll,
	disableNetConnect: base.disableNetConnect,
	enableNetConnect: base.enableNetConnect,
	fake: (basePath, options) => base(basePath ?? /.+/, options),
	restore: base.restore,
};
