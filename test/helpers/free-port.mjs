// Esperar la línea completa: stdout puede partir el número entre chunks.
function readPort(output, line) {
  const port = Number(output.match(line)?.[1]);
  return port > 0 && port <= 65535 ? port : undefined;
}

export function readReadyPort(output) {
  return readPort(output, /^READY:(\d{1,5})\r?\n/m);
}

export function readPanelPort(output) {
  return readPort(output, /^  Panel:   http:\/\/127\.0\.0\.1:(\d{1,5})\/\r?\n/m);
}
