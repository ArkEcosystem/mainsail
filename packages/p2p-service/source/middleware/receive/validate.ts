import type { Contracts } from "@mainsail/contracts";

import { Enums, Identifiers } from "@mainsail/constants";
import { inject, injectable } from "@mainsail/container";
import { RequestError } from "@mainsail/exceptions";

// Checks the decoded request against the schema of its route before anything else looks at it. A peer
// runs the same definitions, so a request that does not fit is a protocol violation: it is answered
// 400 and the connection is closed for that reason, which costs the peer a ban. Bound right after the
// codec middleware and before every step that reads the request.
@injectable()
export class ValidateReceiveMiddleware implements Contracts.P2PWebSocket.ReceiveMiddleware {
	@inject(Identifiers.Cryptography.Validator)
	private readonly validator!: Contracts.Crypto.Validator;

	public async before(context: Contracts.P2PWebSocket.ReceiveContext): Promise<void> {
		const { path, schema } = context.route;

		const { error } = this.validator.validate(schema.request, context.request.data);
		if (error) {
			throw new RequestError(400, `Invalid ${path} request: ${error}`, {
				closeReason: Enums.P2P.CloseReason.ProtocolError,
			});
		}
	}
}
