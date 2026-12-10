import type { Contracts } from "@mainsail/contracts";

import { injectable } from "@mainsail/container";
import { RequestError } from "@mainsail/exceptions";

// Encodes an outgoing request with the route's codec and decodes the response with it.
@injectable()
export class SendCodecMiddleware implements Contracts.P2PWebSocket.SendMiddleware {
	public async before(context: Contracts.P2PWebSocket.SendContext): Promise<void> {
		context.request.payload = context.route.codec.request.serialize(context.request.data);
	}

	public async after(context: Contracts.P2PWebSocket.SendContext): Promise<void> {
		const { codec } = context.route;

		try {
			context.response.data = codec.response.deserialize(context.response.payload);
		} catch (error) {
			throw new RequestError(500, `Cannot decode ${context.route.path} response`, { cause: error });
		}
	}
}
