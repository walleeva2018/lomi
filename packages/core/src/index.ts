// Pure domain logic: no I/O, no DB, no network.
export { isUnchanged, type Comparable } from "./carryover.js";
export { datesIn, normalizeValue, numbersIn, supportedByEvidence, type Normalized } from "./normalize.js";
export { locateEvidence, normalizeWhitespace, type Span } from "./text.js";
export { validateExtraction, type CandidateField, type ValidatedField } from "./validate.js";
