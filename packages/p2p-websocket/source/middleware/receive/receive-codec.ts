import type { Contracts } from "@mainsail/contracts";

import { Enums } from "@mainsail/constants";
import { injectable } from "@mainsail/container";
import { RequestError } from "@mainsail/exceptions";

// Decodes the request with the route's codec and encodes the response with it. Both sides have the same
// codecs, so a request that cannot be decoded was not written by a peer of ours: answered 400 and the
// connection goes.
@injectable()
export class ReceiveCodecMiddleware implements Contracts.P2PWebSocket.ReceiveMiddleware {
	public async before(context: Contracts.P2PWebSocket.ReceiveContext): Promise<void> {
		const { codec } = context.route;

		try {
			context.request.data = codec.request.deserialize(context.request.payload);
		} catch (error) {
			throw new RequestError(400, `Cannot decode ${context.route.path} request`, {
				cause: error,
				closeReason: Enums.P2P.CloseReason.ProtocolError,
			});
		}
	}

	public async after(context: Contracts.P2PWebSocket.ReceiveContext): Promise<void> {
		context.response.payload = context.route.codec.response.serialize(context.response.data);
	}
}
