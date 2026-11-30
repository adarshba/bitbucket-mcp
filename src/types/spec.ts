import type { Json } from "$types/code.js";

export type PrunedSchema = {
  type?: string | undefined;
  enum?: Json[] | undefined;
  required?: string[] | undefined;
  readOnly?: boolean | undefined;
  default?: Json | undefined;
  nullable?: boolean | undefined;
  ref?: string | undefined;
  description?: string | undefined;
  properties?: Record<string, PrunedSchema> | undefined;
  items?: PrunedSchema | undefined;
  additionalProperties?: PrunedSchema | undefined;
  oneOf?: PrunedSchema[] | undefined;
  anyOf?: PrunedSchema[] | undefined;
  allOf?: PrunedSchema[] | undefined;
};

export type Pruner = (schema: Json | undefined, depth: number, seen?: readonly string[]) => PrunedSchema;

export type PrunedMedia = Record<string, { schema: PrunedSchema }>;

export type PrunedParameter = {
  name: string;
  in: string;
  required?: true | undefined;
  description?: string | undefined;
  schema: PrunedSchema;
};

export type PrunedOperation = {
  summary?: string | undefined;
  description?: string | undefined;
  tags?: string[] | undefined;
  parameters?: PrunedParameter[] | undefined;
  requestBody?: { required: boolean; content: PrunedMedia } | undefined;
  responses?: Record<string, { description?: string | undefined; content?: PrunedMedia | undefined }> | undefined;
};
