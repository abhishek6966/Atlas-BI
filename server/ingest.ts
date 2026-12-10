// Compatibility exports. Parsing lives in server/parsers; invoice fields in server/extract.
export { parseFile as ingestFile, type IngestResult } from "./parsers/index";
export { extractDocumentFields, type DocFields } from "./extract/invoice";
