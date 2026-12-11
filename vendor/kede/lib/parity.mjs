const DIRECTIONS = ["missing-in-contract", "missing-in-mcp"];

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function declaredNames(contract) {
  if (!isObject(contract) || !Array.isArray(contract.capabilities)) {
    throw new TypeError("contract $.capabilities: must be an array");
  }
  const names = new Set();
  for (const [index, capability] of contract.capabilities.entries()) {
    const path = "contract $.capabilities[" + index + "]";
    if (!isObject(capability)) throw new TypeError(path + ": must be an object");
    if (typeof capability.kind !== "string") throw new TypeError(path + ".kind: must be a string");
    if (capability.kind !== "mcp_tool") continue;
    if (typeof capability.id !== "string") throw new TypeError(path + ".id: must be a string");
    names.add(capability.id.replace(/^mcp_tool\./, ""));
  }
  return names;
}

function listedNames(toolList) {
  const nameArray = Array.isArray(toolList);
  if (!nameArray && (!isObject(toolList) || !Array.isArray(toolList.tools))) {
    throw new TypeError("tools $: must be an array of names or a tools/list result");
  }
  const tools = nameArray ? toolList : toolList.tools;
  const names = new Set();
  for (const [index, tool] of tools.entries()) {
    const path = (nameArray ? "tools $" : "tools $.tools") + "[" + index + "]";
    if (!nameArray && !isObject(tool)) throw new TypeError(path + ": must be an object");
    const name = nameArray ? tool : tool.name;
    if (typeof name !== "string") {
      throw new TypeError(path + (nameArray ? "" : ".name") + ": must be a string");
    }
    names.add(name);
  }
  return names;
}

function allowedNames(allow) {
  if (!Array.isArray(allow)) throw new TypeError("allow $: must be an array");
  const allowed = new Map(DIRECTIONS.map((direction) => [direction, new Set()]));
  for (const [index, entry] of allow.entries()) {
    const path = "allow $[" + index + "]";
    if (!isObject(entry)) throw new TypeError(path + ": must be an object");
    const { direction, name, reason } = entry;
    if (!allowed.has(direction)) {
      throw new TypeError(path + ".direction: must be " + DIRECTIONS.join(" or "));
    }
    if (typeof name !== "string") throw new TypeError(path + ".name: must be a string");
    if (typeof reason !== "string" || reason.trim() === "") {
      throw new TypeError(path + ".reason: must be a non-blank string");
    }
    allowed.get(direction).add(name);
  }
  return allowed;
}

function difference(left, right, allowed) {
  return [...left].filter((name) => !right.has(name) && !allowed.has(name)).sort();
}

/** Compare MCP name sets, ignoring only the listed directional exceptions. */
export function compareMcpTools(contract, toolList, allow = []) {
  const declared = declaredNames(contract);
  const listed = listedNames(toolList);
  const allowed = allowedNames(allow);
  return {
    missingInContract: difference(listed, declared, allowed.get("missing-in-contract")),
    missingInMcp: difference(declared, listed, allowed.get("missing-in-mcp")),
  };
}
