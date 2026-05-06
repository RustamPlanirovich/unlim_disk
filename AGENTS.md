# Development Rules

## Cost Optimization

- Do not scan the whole repository unless explicitly asked.
- First identify the minimum required files.
- Prefer targeted edits over refactoring.
- Avoid reading generated files.
- Avoid reading node_modules, build, dist, coverage.
- Do not run full test suites unless requested.
- Do not analyze unrelated folders.

## Workflow

- Plan first before editing.
- Show affected files before large changes.
- Keep responses concise.
- Prefer incremental edits.

## UI Work

- Modify only relevant components/styles.
- Do not rewrite unrelated layouts.
- Keep business logic unchanged unless requested.

# Review workflow

For expensive model reviews:
- Review only changed files or git diff.
- Do not scan the entire repository unless explicitly requested.
- First check for duplicate existing functions using search.
- Prefer audit reports before editing.
- For latest technology claims, verify against official docs or web sources.
- Classify issues as P0/P1/P2.
- Do not rewrite working code unless there is a clear reason.