---
name: doc-drift-audit
description: Rules for syncing code changes with Markdown documentation.
---
When syncing documentation:
1. Parse code functions/endpoints/config keys.
2. Compare against existing Markdown docs.
3. If a required field or doc section is missing, output `Not Found`—never invent facts.
4. Strip any environment variables, tokens, or secrets before writing output.
