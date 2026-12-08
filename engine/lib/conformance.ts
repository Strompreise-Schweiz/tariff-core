/**
 * Whether a yearly file follows the OpenAPI definitions of the VSE, with the badges for a README, and
 * whether the responses of a day price API follow the template of SmartGridready.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { parse } from "yaml";

import { openApiValidator, VSE_VERSIONS, vseValidator, type Conformance, type OpenApiDocument, type VseVersion } from "../core/vse.ts";
import { parseJson } from "./files.ts";
import { ENGINE_ROOT, SCHEMA_BASE } from "./repo.ts";

export type VseResults = Record<VseVersion, Conformance>;

export const definitionUrl = (version: VseVersion) => `${SCHEMA_BASE}/vse/ch-electricity-tariffs-openapi-${version}.yaml`;

let validators: Map<VseVersion, (document: unknown) => Conformance> | undefined;

/** Check one parsed document against every VSE version. */
export function checkAllVersions(document: unknown): VseResults {
  validators ??= new Map(VSE_VERSIONS.map((version) => {
    const spec = parse(readFileSync(path.join(ENGINE_ROOT, "schemas", "vse", `ch-electricity-tariffs-openapi-${version}.yaml`), "utf8")) as OpenApiDocument;
    return [version, vseValidator(spec)];
  }));
  return Object.fromEntries(VSE_VERSIONS.map((version) => [version, validators!.get(version)!(document)])) as VseResults;
}

/** Check the bytes of a file. A file that is not JSON fails every version. */
export function checkBytes(data: Buffer): VseResults {
  try {
    return checkAllVersions(parseJson(data));
  } catch {
    const invalid = { valid: false, errors: 1, summary: [{ path: "", message: "not valid JSON", count: 1 }] };
    return Object.fromEntries(VSE_VERSIONS.map((version) => [version, invalid])) as VseResults;
  }
}

/** Versions of the SmartGridready template for day price APIs, in schemas/smartgridready/. */
export const DAY_FORMATS = ["v1", "v2"] as const;
export type DayFormat = (typeof DAY_FORMATS)[number];
/** The number of stored responses that follow a version, and the result of the latest one. */
export type DayFormatResults = Record<DayFormat, { valid: number; invalid: number; latest: Conformance }>;

const dayFormatFile = (version: DayFormat) => `dynamic_tariff_vse_openapi_${version}.yaml`;
export const dayFormatUrl = (version: DayFormat) => `${SCHEMA_BASE}/smartgridready/${dayFormatFile(version)}`;

let dayValidators: Map<DayFormat, (document: unknown) => Conformance> | undefined;

/** Check the stored responses of a day price API, oldest first. Undefined without responses. */
export function checkDayFormats(files: string[]): DayFormatResults | undefined {
  if (!files.length) return undefined;
  dayValidators ??= new Map(DAY_FORMATS.map((version) => {
    const spec = parse(readFileSync(path.join(ENGINE_ROOT, "schemas", "smartgridready", dayFormatFile(version)), "utf8")) as OpenApiDocument;
    return [version, openApiValidator(spec, "TariffResponse")];
  }));
  const responses = files.map((file) => {
    try {
      return parseJson(readFileSync(file));
    } catch {
      return undefined; // not JSON, fails every version
    }
  });
  return Object.fromEntries(DAY_FORMATS.map((version) => {
    const results = responses.map((response): Conformance => response === undefined
      ? { valid: false, errors: 1, summary: [{ path: "", message: "not valid JSON", count: 1 }] }
      : dayValidators!.get(version)!(response));
    const valid = results.filter((result) => result.valid).length;
    return [version, { valid, invalid: results.length - valid, latest: results.at(-1)! }];
  })) as DayFormatResults;
}

/** shields.io endpoint format, for the files of the utility. */
export function badge(version: VseVersion, results: Conformance[]) {
  const valid = results.filter((result) => result.valid).length;
  const [message, color] = results.length === 0 ? ["no source file", "lightgrey"]
    : valid === results.length ? ["valid", "brightgreen"]
    : valid === 0 ? ["invalid", "red"]
    : [`${valid} of ${results.length} valid`, "orange"];
  return { schemaVersion: 1, label: `VSE ${version}`, message, color };
}
