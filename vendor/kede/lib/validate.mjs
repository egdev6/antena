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

function invalidType(errors, path, expected, value) {
  errors.push(path + ": must be " + expected + " (got " + describe(value) + ")");
}

function scenarioValue(accepts, expected) {
  return (value, path, errors) => {
    if (!accepts(value)) invalidType(errors, path, expected, value);
  };
}

function requireField(value, path, errors, key) {
  if (!Object.hasOwn(value, key)) errors.push(propertyPath(path, key) + ": is required");
}

function scenarioObject(fields, optional = [], check) {
  return (value, path, errors) => {
    if (!isObject(value)) return invalidType(errors, path, "an object", value);
    for (const [key, validate] of Object.entries(fields)) {
      const field = propertyPath(path, key);
      if (Object.hasOwn(value, key)) validate(value[key], field, errors);
      else if (!optional.includes(key)) errors.push(field + ": is required");
    }
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(fields, key)) errors.push(propertyPath(path, key) + ": is not an allowed field");
    }
    check?.(value, path, errors);
  };
}

function scenarioRecord(pattern, idDescription, validate) {
  return (value, path, errors) => {
    if (!isObject(value)) return invalidType(errors, path, "an object", value);
    const entries = Object.entries(value);
    if (!entries.length) errors.push(path + ": must contain at least one entry");
    for (const [key, entry] of entries) {
      const field = propertyPath(path, key);
      if (!pattern.test(key)) errors.push(field + ": must use an id with " + idDescription + ", starting with a letter or digit");
      validate(entry, field, errors);
    }
  };
}

const scenarioText = scenarioValue((value) => isString(value) && /\S/.test(value), "a non-blank string");
const scenarioString = scenarioValue(isString, "a string");

function scenarioNotes(value, path, errors) {
  if (!Array.isArray(value)) return invalidType(errors, path, "an array", value);
  for (const [index, item] of value.entries()) scenarioText(item, path + "[" + index + "]", errors);
}

function scenarioInstruct(value, path, errors) {
  scenarioNotes(value, path, errors);
  if (Array.isArray(value) && !value.length) errors.push(path + ": must contain at least one item");
}

function scenarioSections(value, path, errors) {
  scenarioInstruct(value, path, errors);
  if (Array.isArray(value) && new Set(value).size !== value.length) {
    errors.push(path + ": must not repeat section names");
  }
}

function scenarioArgv(value, path, errors) {
  if (value === null) return;
  if (!Array.isArray(value)) return invalidType(errors, path, "an argv array or null", value);
  if (!value.length) errors.push(path + ": must contain at least one argument");
  for (const [index, item] of value.entries()) {
    (index === 0 ? scenarioText : scenarioString)(item, path + "[" + index + "]", errors);
  }
}

function scenarioChoiceOrObject(choice, validate) {
  return (value, path, errors) => {
    if (value === choice) return;
    if (!isObject(value)) return invalidType(errors, path, describe(choice) + " or an object", value);
    validate(value, path, errors);
  };
}

const scenarioDimension = scenarioValue((value) => Number.isInteger(value) && value >= 1, "a positive integer");
const scenarioRegionSide = scenarioValue(
  (value) => Number.isInteger(value) && value >= 160 && value <= 8192 && value % 2 === 0,
  "an even integer from 160 to 8192",
);
const scenarioCoordinate = scenarioValue((value) => Number.isInteger(value) && value >= 0, "a non-negative integer");
const scenarioDuration = scenarioValue(
  (value) => Number.isFinite(value) && value >= 1 && value <= 120, "a number from 1 to 120",
);
const scenarioThumbnail = scenarioValue(
  (value) => Number.isFinite(value) && value >= 0 && value < 120, "a number from 0 (inclusive) to 120 (exclusive)",
);
const scenarioCoverage = { descripcion: scenarioText, uso: scenarioText, no_cubierto: scenarioNotes };
const scenarioTakeFields = { ...scenarioCoverage, duracion_s: scenarioDuration };
const takeRecord = (validate) => scenarioRecord(/^[a-z0-9][a-z0-9_-]*$/, "lowercase letters, digits, hyphens or underscores", validate);

const scenarioNative = scenarioObject({
  ejecutable: scenarioObject({ ruta: scenarioText, proceso: scenarioText }, ["ruta", "proceso"], (value, path, errors) => {
    if (!Object.hasOwn(value, "ruta") && !Object.hasOwn(value, "proceso")) errors.push(path + ": must declare ruta or proceso");
  }),
  version: scenarioObject({
    campo: scenarioValue((value) => ["ProductVersion", "FileVersion"].includes(value), "one of ProductVersion, FileVersion"),
  }, ["campo"]),
  monitor: scenarioChoiceOrObject("principal", scenarioObject({ ancho: scenarioDimension, alto: scenarioDimension })),
  tomas: takeRecord(scenarioObject({
    ...scenarioTakeFields,
    region: scenarioChoiceOrObject("ventana", scenarioObject({ ancho: scenarioRegionSide, alto: scenarioRegionSide })),
    instrucciones: scenarioInstruct,
    condiciones: scenarioNotes,
    cursor: scenarioObject({ x: scenarioCoordinate, y: scenarioCoordinate }),
    prohibido: scenarioNotes,
    miniatura_s: scenarioThumbnail,
  }, ["condiciones", "cursor", "prohibido", "miniatura_s"], (value, path, errors) => {
    if (Object.hasOwn(value, "region") && isObject(value.region)) requireField(value, path, errors, "cursor");
  })),
}, ["version", "monitor"]);

const scenarioManifest = scenarioObject({
  app: scenarioValue((value) => isString(value) && /^[a-z0-9-]+$/.test(value), "a slug of lowercase letters, digits, or hyphens"),
  version: scenarioText,
  instalar: scenarioArgv,
  construir: scenarioArgv,
  $schema: scenarioText,
  nombre: scenarioText,
  escenarios: scenarioText,
  arrancar: scenarioText,
  secciones: scenarioSections,
  fuentes: scenarioObject({ origen: scenarioText, destino: scenarioText, archivos: scenarioNotes }),
  condiciones: scenarioNotes,
  no_cubierto: scenarioNotes,
  externa: scenarioObject({ version: scenarioObject({ ruta: scenarioText, patron: scenarioText }) }),
  pantallas: scenarioRecord(/^[a-z0-9][a-z0-9._-]*$/, "lowercase letters, digits, dots, hyphens or underscores",
    scenarioObject({ ...scenarioCoverage, condiciones: scenarioNotes })),
  tomas: takeRecord(scenarioObject({
    ...scenarioTakeFields,
    viewport: scenarioObject({ width: scenarioDimension, height: scenarioDimension }),
    condiciones: scenarioNotes,
  }, ["condiciones"])),
  nativo: scenarioNative,
}, ["$schema", "nombre", "escenarios", "arrancar", "secciones", "fuentes", "condiciones", "no_cubierto", "externa",
  "pantallas", "tomas", "nativo"], (value, path, errors) => {
  const has = (key) => Object.hasOwn(value, key);
  const web = has("pantallas") || has("tomas");
  if (!(web || has("nativo"))) errors.push(path + ": must declare pantallas, tomas, or nativo");
  if (web || has("arrancar")) requireField(value, path, errors, "escenarios");
  if (web || has("escenarios")) requireField(value, path, errors, "arrancar");
  if (has("pantallas")) requireField(value, path, errors, "secciones");
  if (has("secciones")) requireField(value, path, errors, "pantallas");
});

/** Return structural errors for escenarios/manifest.json, without resolving or executing its commands or hooks. */
export function validateScenarioManifest(manifest) {
  const errors = [];
  scenarioManifest(manifest, "$", errors);
  return errors;
}
