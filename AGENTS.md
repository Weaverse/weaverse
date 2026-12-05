# AGENTS.md - Weaverse SDKs Development Guide

> **Canonical agent instructions:** `AGENTS.md` is the source of truth and may always be updated. Root `CLAUDE.md` is a relative symlink to it and must never become a separate copy. Push completed instruction changes to the repository's default branch.

## Project Overview

Monorepo of SDKs for integrating React/JamStack frameworks (Shopify Hydrogen, React Router, Next.js) with the Weaverse Headless CMS. Provides visual page building, theme customization, and content management through a drag-and-drop editor.

## Quick Reference

| Task | Command |
|------|---------|
| Install dependencies | `pnpm install` |
| Build all packages | `pnpm run build` |
| Dev with hot reload | `pnpm run dev` |
| Run all tests | `pnpm run test` |
| Run single test file | `pnpm exec vp test --run path/to/file.test.ts` |
| Typecheck all packages | `pnpm run typecheck` |
| Check packed public APIs | `pnpm run package:check` |
| Accept intentional API report changes | `pnpm run api:report` |
| Lint/format check | `pnpm run check` (`vp check`) |
| Lint/format fix | `pnpm run check:fix` |
| Format only | `pnpm run format` (`vp fmt`) |

### Single Package Commands

```sh
pnpm exec vp run --filter @weaverse/core dev
pnpm exec vp run --cache --fail-if-no-match --filter @weaverse/react build
pnpm exec vp run --no-cache --fail-if-no-match --filter @weaverse/hydrogen test
```

## Monorepo Architecture

### Package Manager & Tooling

- **Package manager**: pnpm 12.21.0 (use `pnpm install`, NOT npm/bun install)
- **Script runner**: pnpm (`pnpm run <script>` from any workspace package)
- **Test runner**: Vite+ (`vp test` with the catalog's matching Vitest). Packages without local configuration pass `--config ../../vite.config.ts` because tests run from each package's own directory.
- **Build orchestrator**: Vite Task. `pnpm run build:graph` prints the package build plan as JSON without building. Put `--filter` before the task name; arguments after it go to the leaf command.
- **Linting/Formatting:** Vite+ — Oxlint (`vp lint`) and Oxfmt (`vp fmt`), configured in the `lint` and `fmt` blocks of the root `vite.config.ts`. The rule set carries over the retired Biome + ultracite policy at the same severities; the parity ledger is in `.specs/2026-11-20-sdk-viteplus-checks.md`. Lint errors fail; warnings print
- **Pre-commit hooks**: Lefthook runs `vp fmt` (re-staged) then `vp lint` on staged files
- **CI**: GitHub Actions on Node 26 — `pnpm run ci` (`vp check`) + `pnpm run typecheck` + `pnpm run test` + `pnpm run package:check`
- **Releases**: Git tag + `pnpm publish` workflow via `.claude/skills/releasing-weaverse-sdks/` skill (core, react, hydrogen stay in sync)

### Package Dependency Graph

```
@weaverse/hydrogen → @weaverse/react → @weaverse/core
                   → @weaverse/schema
                   (React Router and Next.js adapters; `next` is an optional peer)
@weaverse/react    → @weaverse/core
@weaverse/core     ← foundation, no internal deps
@weaverse/schema (v0.8.2)   ← independent versioning (Zod-based)
@weaverse/cli               ← CLI tools (JavaScript)
@weaverse/i18n              ← internationalization
@weaverse/remix             ← Remix integration
@weaverse/experiments       ← A/B testing (independent; zero-dep engine + optional react peer)
```

### Key Directories

```
packages/
  core/          Framework-agnostic foundation (event system, types, utilities)
  react/         React bindings (hooks, context, components)
  hydrogen/      Shopify Hydrogen integration: React Router adapter, and the
                 Next.js adapter in src/next (/next, /next/server entries)
  schema/        Zod-based schema definitions for component settings
  cli/           CLI tools
  biome/         Shared Biome configuration (deprecated; this repo uses Vite+)
  i18n/          Internationalization utilities
  remix/         Remix integration
  experiments/   Framework-agnostic A/B testing (engine + /server + /react)
templates/
  pilot/         Example Hydrogen storefront theme
archived/
  next/          Archived @weaverse/next (adapter moved to hydrogen), do not modify
  shopify/       Archived, do not modify
```

### Build Configuration (vp pack + tsrs declarations)

Each package `build` runs `vp pack` (Vite+ / tsdown) for JavaScript, then `scripts/build-declarations.mjs` for types:
- **Entries**: `src/index.ts` plus package subpath entries (`hydrogen`: `src/react.ts`, `src/react-router.ts`, `src/next.ts`, `src/next-server.ts`, `src/internal.ts`, `src/manifest.ts`; `schema`: `src/manifest.ts`; `experiments`: `src/server.ts`, `src/react.tsx`)
- **Formats**: ESM + CJS with sourcemaps; `vp pack` declaration output is off
- **Declarations**: emitted by the pinned tsrs CLI into `dist/types/` (`.d.ts` and `.d.cts`, with maps)
- **Config**: CLI flags in the package `build` script, or `packages/<name>/vite.config.ts` (`pack` block) where options need code (`core`, `hydrogen`: its Next.js client boundary is built as a separate `'use client'` file)

## Code Style

### Enforced by Oxfmt and Oxlint

| Rule | Setting |
|------|---------|
| Indentation | 2 spaces |
| Quotes | Single quotes (`'`) |
| Semicolons | As needed (not mandatory) |
| Trailing commas | ES5 style |
| Variable declarations | Both `let` and `const` are allowed; no keyword preference or `ALL_CAPS` restriction on `const` bindings. |
| `any` type | Warned — avoid, use proper types |
| Unused imports | Warned — remove them |
| Unused variables | Warned — remove them |
| `forEach` | Warned — prefer `for...of` loops |
| `console.*` | Allowed — log with context |
| Optional chaining | Warned — prefer `?.` over `&&` chains |
| Namespace imports | Warned — use named imports, not `import * as` |

### Naming Conventions

- `camelCase` — variables, functions, methods
- `PascalCase` — React components, interfaces, type aliases, classes
- `ALL_CAPS` — true constants
- `_prefix` — private class members

### TypeScript

- Target: `esnext`, JSX: `react-jsx`, Module resolution: `bundler`
- Compiler: pinned `tsrs` (TypeScript 7 native). Supported development hosts for builds, typecheck and API/package checks remain macOS arm64 and Linux x64/arm64 (glibc and musl). Published SDK packages carry no such host restriction. Package `typecheck` scripts run `tsrs --noEmit`; `scripts/build-declarations.mjs` emits declarations with the tsrs CLI. Do not add `tsc`/`tsgo` fallbacks.
- Packed consumer checks cover NodeNext, Node16 and Bundler resolution. TypeScript `moduleResolution: Node10` is not a supported consumer mode.
- Public API gate: `pnpm run api:check` / `api:report` run `scripts/api-reports.mjs`, which builds each published declaration entrypoint's API model on the tsrs checker (`scripts/public-api-model.mjs`, replacing API Extractor and its bundled TypeScript 5.9). It fails on declaration diagnostics, forgotten (unexported but referenced) declarations, unresolved `{@link}` targets, a missing `@packageDocumentation`, undocumented public members and any drift from the committed `api-reports/*.api.md` and runtime-export report. A non-zero exit is a failed gate; regenerate reports only for intentional API changes.
- **Export only what a consumer uses.** Every new public export, from a package entry or re-exported from another `@weaverse/*` package, must name a real consumer (a theme, Pilot, Builder or tooling) in the PR description. Re-export the specific names that consumer imports, never `export *` from another package, and don't add helper types, constants or variants "for completeness": callers get parameter and return types through the function signature. Studio-only helpers stay in the package that defines them (Builder imports them from there). A regenerated API report is not a review: the reviewer checks each added line in `api-reports/` against a named consumer.
- `strict: false` but `strictNullChecks: true`
- Use `type` keyword for type-only imports: `import type { Foo } from 'bar'`
- Prefer interfaces over type aliases for object shapes
- No `any` — use `unknown` with type guards if needed

### React

- Functional components with hooks only (no class components)
- Never call hooks conditionally
- CSS Modules for styling
- Error Boundaries for error handling
- Use `React.memo`, `useMemo`, `useCallback` for performance-critical paths

### General Patterns

- Arrow functions for callbacks
- `async/await` — no `.then()` chains
- Destructuring for objects and arrays
- Template literals for string interpolation
- Optional chaining (`?.`) and nullish coalescing (`??`) — always

## Testing

### Framework

Vitest through Vite+ (`vp test`). Tests exist for `hydrogen`, `react`, `schema`, and `i18n` packages.

### Test File Location

```
packages/hydrogen/__tests__/**/*.test.ts
packages/react/test/**/*.test.ts
packages/schema/test/**/*.test.ts
packages/i18n/__tests__/**/*.test.ts
```

### Core Testing Directive

Write tests exclusively to verify complex logic, secure critical paths, and prevent regressions. Discard tests written solely for line-coverage metrics.

#### 1. Target Selection (The 80/20 Rule)

- **Ignore Boilerplate:** Never test language standards, generated code, simple getters/setters, or pure pass-through methods.
- **Target Complexity:** Test only functions containing conditional logic (`if`, `switch`), state changes, or data transformations.
- **Isolate Boundaries:** Mock all external I/O, databases, and network calls. Test internal business logic natively.

#### 2. Structural Integrity (AAA & Naming)

- **Strict AAA:** Physically separate Arrange, Act, and Assert phases with blank lines. Never entangle setup with execution.
- **Concrete Naming:** Use `should_[ExpectedBehavior]_when_[StateUnderTest]`.
- **High Signal-to-Noise:** Enforce one logical assertion per test. Remove all visual and logical clutter.

#### 3. Execution & Validation (F.I.R.S.T. & TDD)

- **Fast & Independent:** Tests must execute in milliseconds, share zero state, and run deterministically in any environment.
- **Agentic TDD:** Output the failing test first. Verify it fails. Only then, generate the implementation code.
- **Prove Necessity:** A test is invalid until proven to fail. If mutating the source code does not break the test, delete the test.

### Test Structure (AAA Pattern)

Always structure tests with clear **Arrange → Act → Assert** sections:

```typescript
import { describe, it, expect } from 'vitest'

describe('WeaverseClient', () => {
  it('should_resolve_projectId_from_URL_query_param', () => {
    // Arrange
    let request = new Request('https://example.com?projectId=url-project')
    let context = createMockContext({ request })

    // Act
    let client = new WeaverseClient(context)
    let result = client.getProjectId()

    // Assert
    expect(result).toBe('url-project')
  })
})
```

### FIRST Principles

Tests must be:
- **F**ast — No network calls, minimal I/O, mock external dependencies
- **I**ndependent — Each test runs in isolation, no shared mutable state
- **R**epeatable — Same input → same output, every time
- **S**elf-validating — Assert outcomes explicitly, no manual inspection
- **T**imely — Write tests alongside or before implementation

### Test Patterns

```typescript
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Mock factories for consistent test setup
function createMockContext(overrides = {}) {
  return {
    storefront: { i18n: { language: 'EN', country: 'US' } },
    env: { WEAVERSE_PROJECT_ID: 'default-project' },
    cache: { put: vi.fn(), match: vi.fn() },
    ...overrides,
  }
}

// Suppress console noise in expected error tests
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

// Error regex constants at top for reusability
const INVALID_PROJECT_ID_ERROR = /Invalid projectId/
const TIMEOUT_ERROR = /Request timeout/
```

### Running Tests

```sh
# All tests
pnpm run test

# Single package
pnpm exec vp run --no-cache --fail-if-no-match --filter @weaverse/hydrogen test

# Single file
pnpm exec vp test --run packages/hydrogen/__tests__/weaverse-client.test.ts

# Watch mode
pnpm exec vp test packages/hydrogen/__tests__/weaverse-client.test.ts

# Coverage
pnpm exec vp test --run --coverage
```

## Component Schema Pattern

When creating Weaverse components for Hydrogen, use `createSchema` with `settings` array:

```typescript
import { createSchema, type HydrogenComponentProps } from '@weaverse/hydrogen'

// Component definition
export let MyComponent = forwardRef<HTMLDivElement, HydrogenComponentProps>((props, ref) => {
  let { children, ...rest } = props
  return <div ref={ref} {...rest}>{children}</div>
})

// Schema — use `settings`, NOT `inspector`
export let schema = createSchema({
  type: 'my-component',
  title: 'My Component',
  settings: [
    {
      type: 'text',
      name: 'heading',
      label: 'Heading',
      defaultValue: 'Hello World',
    },
  ],
})

export default MyComponent
```

**Important**: Always use `settings` in schema definitions, never `inspector` (deprecated).

## Import Patterns

```typescript
// Named imports from packages
import { WeaverseClient, fetchWeaverseData } from '@weaverse/hydrogen'

// Type-only imports
import type { HydrogenComponentProps, WeaverseLoaderData } from '@weaverse/hydrogen'

// Relative imports within a package
import { someUtil } from './utils'

// NO namespace imports (warned by Oxlint)
// ❌ import * as Utils from './utils'
// ✅ import { specificUtil } from './utils'
```

## Error Handling

- `try/catch` for all async operations
- React Error Boundaries for component-level errors
- Log errors with context (what operation failed, relevant data)
- Never swallow errors silently

```typescript
try {
  let data = await fetchWeaverseData(args)
} catch (error) {
  console.error('[WeaverseClient] Failed to fetch data:', { error, args })
  throw error
}
```

## CI/CD & Release Process

### SDK Reference (docs.weaverse.io)

The SDK reference on docs.weaverse.io is generated from TSDoc by `pnpm sdk:reference`: TypeDoc JSON per framework adapter of `@weaverse/hydrogen`, `react-router.json` (from `/react-router`) and `next.json` (modules `next` and `next-server`, from `/next` and `/next/server`). Both adapter entries re-export the core and `/react`, so those have no artifact of their own; `/internal` is never documented. Write public API docs as TSDoc: a summary, `@param`/`@returns`, `@example` with fenced code importing from the public entry (`@weaverse/hydrogen/react-router` or `@weaverse/hydrogen/next`), and `@category` on every exported function, class and variable of those entries (`Components`, `Hooks`, `Utilities` or `Schema`). Interfaces and type aliases take no category; they are listed under Types. Put details in the summary, not in `@remarks`: the Mintlify renderer drops `@remarks` blocks. Write one `@example` per symbol: the renderer shows only the first, so put several fenced code blocks, with a line of prose before each, in that one block. Prefer `interface` over a type alias for exported object types: the renderer shows an object-literal alias as `type X = void` and lists no members, while an interface page lists them. Use `interface X extends A` for `A & {...}`. Where an interface cannot work (for example, a constraint requires an index signature), keep the alias and tag it `@interface` so TypeDoc documents it as one. `{@link}` only symbols the same entry exports, or TypeDoc warns. A stable release triggers `.github/workflows/sdk-reference.yml`, which opens the docs PR.

### Pre-commit (Lefthook)

Runs automatically on `git commit`:
1. `vp fmt` on staged files, re-staging the formatted output
2. `vp lint` on staged JS/TS files (check only, no auto-fix)
3. Commit proceeds if there are no lint errors

### CI Pipeline (GitHub Actions)

1. `pnpm run ci` (`vp check`) — format + lint check (fails on unformatted files or lint errors)
2. `pnpm run typecheck` — TypeScript type checking (tsrs)

### Releasing

Uses a Claude Code skill (`.claude/skills/releasing-weaverse-sdks/SKILL.md`) for releases:
1. Tell Claude which packages to release and the bump type (e.g., "release the fixed group as minor")
2. The skill runs: verify → bump → build → publish to npm → tag → GitHub Release → sync dev
3. Core, React, and Hydrogen versions stay in sync (fixed group); the Next.js adapter ships inside Hydrogen
4. Schema, CLI, Biome (deprecated, frozen at 5.8.0), and i18n are versioned independently
5. See the skill file for the full 13-step ritual

## Spec-Driven Development (SDD)

> **Full convention**: read [`.claude/rules/spec-driven-development.md`](./.claude/rules/spec-driven-development.md) — it is the authoritative reference. Summary only:

- **Issue-first, single-spec**: issues own owner/priority/milestone/status/discussion; one spec file owns requirements, acceptance, approach, and verification; PRs own evidence. Never mirror the same metadata or checklist in two places.
- Issue-governed work links to its real GitHub issue before implementation. Follow the repo's branch/release policy; resolve both the PR base and the remote default. Default-targeting PRs that fully resolve the issue use a closing keyword; legitimate non-default PRs use GitHub's explicit Development link. Read the link back either way; never retarget a PR just to link it.
- Before creating an issue, search related `Weaverse` issues in all states (open and closed). Reuse a matching one, even if closed; if its scope changed, editing the issue body is an external write that needs approval for that issue and payload (read it first, preserve history/metadata, read back). Create new only when no genuine match exists. Reopen only when work actually resumes within authorization.
- Small clear bugs/maintenance use the issue as the mini-spec. Substantive work uses one flat file `.specs/YYYY-MM-DD-what-update.md` (single hyphen after the date; no feature folder or per-spec `README.md`; sections Outcome; Scope & contract; Acceptance; Approach; Verification). No new `plan.md`/`work-logs.md`/`design.md`/`tasks.md`/`handoff.md` by default.
- Search existing specs first and update the closest canonical spec in place. The filename date is the creation date: never rename the file on update. Leave untouched legacy `.specs/YYYY-MM-DD--title/` folders as they are; when substantively editing one, consolidate that outcome into one flat spec file so only one maintained contract remains.
- Requirements are concise, portable, professionally revised (no raw chat or private source paths); always redact secrets and private session material.

## Common Pitfalls

- **Don't use `npm install` / `bun install`** — use `pnpm install` for dependency management
- **Don't use double quotes** — Oxfmt enforces single quotes
- **Don't use `inspector` in schemas** — use `settings` (inspector is deprecated)
- **Don't use namespace imports** — use named imports (`import { x }` not `import * as`)
- **Don't modify `archived/` or `templates/`** — these are excluded from linting
- **Don't add semicolons everywhere** — Oxfmt omits them (`semi: false`)
- **Don't use `.then()` chains** — use `async/await`
