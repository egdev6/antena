# Vendored Kede contracts v1

The schemas and the two dependency-free modules are unmodified copies from
[Kede commit `507b8c23db0c022772767167ca299e4cc4596041`](https://github.com/egdev6/kede/tree/507b8c23db0c022772767167ca299e4cc4596041).
The paths match the upstream checkout.

- `schema/capabilities.v1.schema.json` describes `capabilities.json`, including the
  publishing convention for `scenario` entries.
- `schema/scenarios.v1.schema.json` describes `escenarios/manifest.json`.
- `lib/validate.mjs` validates both formats and checks capability uniqueness by
  `kind` + `id`, just as the upstream `validate` and `validate-scenarios` commands do.
- `lib/parity.mjs` compares the declared MCP tools with the live discovery response,
  just as the upstream `kede-capabilities parity` command does.

The Antena test suite uses these modules without a Kede checkout, network access,
or an extra dependency. Update the four copies and this pin together.
