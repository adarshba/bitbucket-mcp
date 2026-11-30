import { writeFileSync } from "node:fs";
import { z } from "zod";
import { SPEC_REQUEST_DEPTH, SPEC_RESPONSE_DEPTH, SPEC_SOURCE_URL } from "$constants";
import type { Json, PrunedMedia, PrunedOperation, PrunedParameter, PrunedSchema, Pruner } from "$types";

const OUTPUT = new URL("../spec/bitbucket-dc.json", import.meta.url);
const METHODS = ["get", "post", "put", "patch", "delete"] as const;

const OpenApiSchema = z.object({
  info: z.object({ version: z.string() }),
  paths: z.record(z.string(), z.record(z.string(), z.json())),
  components: z.object({ schemas: z.record(z.string(), z.json()) }),
});

const NodeSchema = z.object({
  $ref: z.string().optional().catch(undefined),
  type: z.string().optional().catch(undefined),
  enum: z.array(z.json()).optional().catch(undefined),
  required: z.array(z.string()).optional().catch(undefined),
  readOnly: z.boolean().optional().catch(undefined),
  default: z.json().optional(),
  nullable: z.boolean().optional().catch(undefined),
  description: z.string().optional().catch(undefined),
  writeOnly: z.boolean().optional().catch(undefined),
  properties: z.record(z.string(), z.json()).optional().catch(undefined),
  items: z.json().optional(),
  additionalProperties: z.record(z.string(), z.json()).optional().catch(undefined),
  oneOf: z.array(z.json()).optional().catch(undefined),
  anyOf: z.array(z.json()).optional().catch(undefined),
  allOf: z.array(z.json()).optional().catch(undefined),
});

const MediaSchema = z.record(z.string(), z.object({ schema: z.json().optional() }).catch({}));

const OperationSchema = z.object({
  summary: z.string().optional().catch(undefined),
  description: z.string().optional().catch(undefined),
  tags: z.array(z.string()).optional().catch(undefined),
  parameters: z
    .array(
      z.object({
        name: z.string().default(""),
        in: z.string().default(""),
        required: z.boolean().optional().catch(undefined),
        description: z.string().optional().catch(undefined),
        schema: z.json().optional(),
      }),
    )
    .optional()
    .catch(undefined),
  requestBody: z
    .object({ required: z.boolean().optional().catch(undefined), content: MediaSchema })
    .optional()
    .catch(undefined),
  responses: z
    .record(
      z.string(),
      z
        .object({
          description: z.string().optional().catch(undefined),
          content: MediaSchema.optional().catch(undefined),
        })
        .catch({}),
    )
    .optional()
    .catch(undefined),
});

function plain(html: string): string {
  return html
    .replaceAll(/<[^>]+>/gu, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replaceAll(/[ \t]+/gu, " ")
    .replaceAll(/\s*\n\s*/gu, "\n")
    .trim();
}

function createPruner(components: Record<string, Json>, describe: boolean): Pruner {
  function prune(schema: Json | undefined, depth: number, seen: readonly string[] = []): PrunedSchema {
    const parsed = NodeSchema.safeParse(schema);
    if (!parsed.success || typeof schema !== "object" || schema === null || Array.isArray(schema)) return {};
    const node = parsed.data;
    if (node.$ref !== undefined) {
      const name = node.$ref.split("/").at(-1) ?? node.$ref;
      if (seen.includes(name) || depth <= 0) return { type: "object", ref: name };
      return prune(components[name], depth, [...seen, name]);
    }
    if (depth <= 0) return node.type === undefined ? {} : { type: node.type };

    const properties = node.properties;
    return {
      type: node.type,
      enum: node.enum,
      required: node.required,
      readOnly: node.readOnly,
      default: node.default,
      nullable: node.nullable,
      description: describe && node.description !== undefined ? plain(node.description) : undefined,
      properties:
        properties === undefined
          ? undefined
          : Object.fromEntries(
              Object.entries(properties)
                .filter(([, value]) => NodeSchema.safeParse(value).data?.writeOnly !== true)
                .map(([key, value]) => [key, prune(value, depth - 1, seen)]),
            ),
      items: node.items === undefined ? undefined : prune(node.items, depth - 1, seen),
      additionalProperties:
        node.additionalProperties === undefined ? undefined : prune(node.additionalProperties, depth - 1, seen),
      oneOf: node.oneOf?.map((variant) => prune(variant, depth, seen)),
      anyOf: node.anyOf?.map((variant) => prune(variant, depth, seen)),
      allOf: node.allOf?.map((variant) => prune(variant, depth, seen)),
    };
  }

  return prune;
}

function pruneMedia(media: z.infer<typeof MediaSchema>, prune: Pruner, depth: number): PrunedMedia {
  return Object.fromEntries(
    Object.entries(media).map(([type, { schema }]) => [type, { schema: prune(schema, depth) }]),
  );
}

function pruneOperation(operation: Json, pruneRequest: Pruner, pruneResponse: Pruner): PrunedOperation {
  const parsed = OperationSchema.parse(operation);
  const parameters = parsed.parameters?.map((parameter): PrunedParameter => ({
    name: parameter.name,
    in: parameter.in,
    required: parameter.required === true ? true : undefined,
    description:
      parameter.description === undefined || parameter.description === "" ? undefined : plain(parameter.description),
    schema: pruneRequest(parameter.schema, SPEC_REQUEST_DEPTH),
  }));
  const body = parsed.requestBody;
  const responses = parsed.responses;
  return {
    summary: parsed.summary,
    description: parsed.description === undefined ? undefined : plain(parsed.description),
    tags: parsed.tags,
    parameters,
    requestBody:
      body === undefined
        ? undefined
        : { required: body.required === true, content: pruneMedia(body.content, pruneRequest, SPEC_REQUEST_DEPTH) },
    responses:
      responses === undefined
        ? undefined
        : Object.fromEntries(
            Object.entries(responses).map(([status, response]) => [
              status,
              {
                description: response.description === undefined ? undefined : plain(response.description),
                content:
                  status.startsWith("2") && response.content !== undefined
                    ? pruneMedia(response.content, pruneResponse, SPEC_RESPONSE_DEPTH)
                    : undefined,
              },
            ]),
          ),
  };
}

async function main(): Promise<void> {
  const download = await fetch(SPEC_SOURCE_URL);
  if (!download.ok) {
    throw new Error(`GET ${SPEC_SOURCE_URL} returned HTTP ${download.status}`);
  }
  const source = OpenApiSchema.parse(await download.json());
  const pruneRequest = createPruner(source.components.schemas, true);
  const pruneResponse = createPruner(source.components.schemas, false);

  const paths = Object.fromEntries(
    Object.entries(source.paths).map(([path, item]) => [
      `/rest${path}`,
      Object.fromEntries(
        METHODS.flatMap((method) => {
          const operation = item[method];
          return operation === undefined ? [] : [[method, pruneOperation(operation, pruneRequest, pruneResponse)]];
        }),
      ),
    ]),
  );

  const text = JSON.stringify({ version: source.info.version, paths });
  writeFileSync(OUTPUT, `${text}\n`);
  process.stdout.write(`Wrote ${OUTPUT.pathname}: ${Object.keys(paths).length} paths, ${text.length} bytes\n`);
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
  process.exit(1);
});
