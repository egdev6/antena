const FORMAT = /^[a-z0-9-]+\.capabilities\/v1$/;
const COMMIT = /^[0-9a-fA-F]{7,40}$/;
const KIND = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const STATUSES = ["stable", "experimental", "deprecated", "blocked"];
const OPTIONAL_HEADER = ["$schema", "app", "generatedAt"];
const HEADER_FIELDS = new Set(["format", "version", "commit", "capabilities", ...OPTIONAL_HEADER]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isString(value) {
  return typeof value === "string";
}

function describe(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return typeof value;
}

function propertyPath(parent, key) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
    ? parent + "." + key
    : parent + "[" + JSON.stringify(key) + "]";
}

/** Return all v1 validation errors (as JSON-path-prefixed strings), or an empty array. */
export function validateCapabilities(contract) {
  if (!isObject(contract)) return ["$: must be an object (got " + describe(contract) + ")"];

  const errors = [];
  function field(object, key, parent, { required = true, accepts = isString, expected = "a string" } = {}) {
    const path = propertyPath(parent, key);
    if (!Object.hasOwn(object, key)) {
      if (required) errors.push(path + ": is required");
      return undefined;
    }
    const value = object[key];
    if (!accepts(value)) {
      errors.push(path + ": must be " + expected + " (got " + describe(value) + ")");
      return undefined;
    }
    return value;
  }

  const format = field(contract, "format", "$");
  if (format !== undefined && !FORMAT.test(format)) {
    errors.push("$.format: must match <app>.capabilities/v1 (app: lowercase letters, digits, or hyphens; got " + describe(format) + ")");
  }
  field(contract, "version", "$");
  const commit = field(contract, "commit", "$");
  if (commit !== undefined && !COMMIT.test(commit)) {
    errors.push("$.commit: must be 7 to 40 hexadecimal characters (got " + describe(commit) + ")");
  }
  const capabilities = field(contract, "capabilities", "$", { accepts: Array.isArray, expected: "an array" });
  for (const key of OPTIONAL_HEADER) field(contract, key, "$", { required: false });
  for (const key of Object.keys(contract)) {
    if (!HEADER_FIELDS.has(key)) errors.push(propertyPath("$", key) + ": is not an allowed top-level field");
  }
  if (capabilities === undefined) return errors;

  const seenIds = new Map();
  for (const [index, capability] of capabilities.entries()) {
    const path = "$.capabilities[" + index + "]";
    if (!isObject(capability)) {
      errors.push(path + ": must be an object (got " + describe(capability) + ")");
      continue;
    }

    const id = field(capability, "id", path);
    const kind = field(capability, "kind", path);
    if (id !== undefined) {
      const identity = String(kind) + "\u0000" + id;
      const firstPath = seenIds.get(identity);
      if (firstPath === undefined) {
        seenIds.set(identity, path + ".id");
      } else {
        errors.push(path + ".id: duplicates " + firstPath + " (" + describe(id) + ") with the same kind");
      }
    }
    if (kind !== undefined && !KIND.test(kind)) {
      errors.push(path + ".kind: must be lowercase snake_case (got " + describe(kind) + ")");
    }
    field(capability, "purpose", path);
    for (const key of ["props", "limits"]) {
      field(capability, key, path, {
        required: false,
        accepts: (value) => Array.isArray(value) || isObject(value),
        expected: "an array or object",
      });
    }
    field(capability, "since", path, { required: false });
    field(capability, "status", path, {
      required: false,
      accepts: (value) => STATUSES.includes(value),
      expected: "one of " + STATUSES.join(", "),
    });
  }
  return errors;
}
