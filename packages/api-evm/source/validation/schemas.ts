import type { AnySchemaObject } from "ajv";

export const schemas: Record<"blockTag", AnySchemaObject> = {
	blockTag: {
		$id: "blockTag",
		anyOf: [
			{
				enum: ["latest", "pending", "safe", "finalized"],
				type: "string",
			},
			{
				$ref: "prefixedQuantityHex",
			},
		],
	},
};
