# Vendored Kede capabilities v1

The schema and the two dependency-free modules are unmodified copies from
[Kede commit `e5163dc4be3e767be17e5c8642c48290d951c892`](https://github.com/egdev6/kede/tree/e5163dc4be3e767be17e5c8642c48290d951c892).
The paths match the upstream checkout.

- `schema/capabilities.v1.schema.json` is the editor schema for `capabilities.json`.
- `lib/validate.mjs` enforces the schema and the uniqueness of each `kind` + `id`.
- `lib/parity.mjs` compares the declared MCP tools with the live discovery response,
  just as the upstream `kede-capabilities parity` command does.

The Antena test suite uses these modules without a Kede checkout, network access,
or an extra dependency. Update all three files and this pin together.
