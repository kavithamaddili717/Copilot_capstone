---
description: Run the 7-point capstone code review checklist.
---
Review all code in `src/` and `tests/` against `docs/requirements.md` using a Markdown table covering these exact 7 areas:
1. Correctness (matches requirements.md?)
2. Security (secrets excluded? inputs validated?)
3. Error Handling (API failures, missing files, empty repos handled?)
4. Test Coverage (happy path AND 'Not Found' / missing-field edge cases?)
5. Code Clarity (self-explanatory function names?)
6. DRY Principle (any duplicated logic to refactor?)
7. Dependency Safety (any outdated or vulnerable packages?)
