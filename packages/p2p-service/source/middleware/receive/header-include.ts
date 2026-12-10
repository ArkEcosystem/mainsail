import type { Contracts } from "@mainsail/contracts";

import { Identifiers } from "@mainsail/constants";
import { inject, injectable } from "@mainsail/container";

// Adds our header to every response. Bound after the codec middleware so its `after` runs before the
// response is encoded.
@injectable()
export class HeaderIncludeReceiveMiddleware implements Contracts.P2PWebSocket.ReceiveMiddleware {
	@inject(Identifiers.P2P.Header.Factory)
	private readonly headerFactory!: Contracts.P2PService.HeaderFactory;

	public async after(context: Contracts.P2PWebSocket.ReceiveContext): Promise<void> {
		context.response.data = {
			...(context.response.data as object),
			headers: this.headerFactory().toData(),
		};
	}
}
