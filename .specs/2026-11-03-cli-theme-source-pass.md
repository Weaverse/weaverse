# Theme source install in `@weaverse/cli create` (`--pass`, free handles, Weaverse templates)

Issues: [Weaverse/builder#3255](https://github.com/Weaverse/builder/issues/3255) (`--pass`), [Weaverse/builder#3157](https://github.com/Weaverse/builder/issues/3157) (free partner handles), [#609](https://github.com/Weaverse/weaverse/issues/609) (Weaverse templates from the published Portal source). The shared contract lives with the Weaverse Partner Program spec.

## Outcome

A shop with a license for a partner theme copies `npx @weaverse/cli@latest create --pass=<pass>` from its Weaverse dashboard and gets the theme's source as a local project, set up the same way as a template project. The pass is one-time and short-lived, so the CLI never stores or re-sends it.

## Scope & contract

- **Flag:** `create --pass=<pass>` replaces `--template`. `--pass` with `--template` or `--commit` fails before any request.
- **Free partner themes (builder#3157):** `--template=<handle>` that is not a Weaverse template is the handle of a free partner theme. A value that cannot be a handle (lowercase letters, digits, single hyphens) fails before any request with the Weaverse template list. Otherwise the same flow as `--pass` runs with request body `{ "handle": "<handle>" }` (no pass to spend); `--commit` is refused before any request. Its errors: `not_found` (no such template or free partner theme, lists the Weaverse templates and `weaverse.io/themes`), `not_free` (paid theme: buy it on `weaverse.io/themes/<handle>` and create a project from it in the dashboard), `rate_limited`.
- **Weaverse templates (#609):** the five built-in names (pilot, naturelle, aspen, maison, forward) keep the template flow (prompts, folder, `.env`, next steps from the static template entry), but their source comes from the release published in the Partners Portal, the same one the dashboard installs:
  - Without `--commit`, the CLI first asks `{ "handle": "<name>" }` (15 s timeout). A source is downloaded, checked against its SHA-256 and extracted with the same safety rules as below; `.weaverse/` and `.github/` are removed as for GitHub downloads.
  - Fallback to the GitHub `main` branch archive only when the lookup answers `not_found` (the template is not published yet), cannot reach Builder (network error, timeout) or gets a 5xx. These are the states where the Portal has nothing better to offer, so each template switches to its Portal release as soon as it is published, without a new CLI release.
  - `not_free` and `rate_limited` stop the run with a message that points to `--commit=<sha>`: falling back there would silently install a different source than the dashboard. Other 4xx and a malformed success body also stop the run. A download, checksum or extraction failure after a successful lookup stops the run too (no fallback to another revision), with the same `--commit` hint.
  - A confirmed overwrite (`--force` or the prompt) empties the folder only once a source is downloaded (and, from the Portal, verified), so a failed lookup, download or checksum leaves the folder as it was. As in the `--pass` flow, a zip rejected while unpacking stops after the folder was emptied.
  - `--template` is trimmed before it is matched, so `"pilot "` is still the pilot template.
  - The template details end with one gray `Source:` line: `Weaverse release <fileName> (revision <revisionId>)`, or the GitHub archive URL with the fallback reason in parentheses.
  - `--commit=<sha>` is an explicit GitHub mode: it skips the Portal and downloads that commit's archive.
  - The interactive template prompt keeps the static list of five. The static list stays as the fallback source and template metadata until the GitHub fallback is dropped in a later release.
- **Builder origin:** `https://studio.weaverse.io`; overridden by the hidden `--api-base` flag, then the `WEAVERSE_BUILDER_URL` env var (testing only).
- **Request:** `POST {origin}/api/public/theme-source` with JSON `{ "pass": "<pass>" }` (spends the pass) or `{ "handle": "<handle>" }` (free themes, nothing spent).
  - 200: `{ url, handle, fileName, sha256, revisionId }`; `url` is a presigned GET valid about 2 minutes, `sha256` the hex SHA-256 of the zip bytes. A body without these fields is an error.
  - Errors carry `{ "error": code }`. The CLI prints one message per code and exits 1:

    | Code | Message ends with |
    | --- | --- |
    | `invalid_pass` | check the whole command was copied; get a new install command |
    | `expired_pass`, `used_pass`, `not_found` | get a new install command from your Weaverse dashboard |
    | `no_license` | check the theme in your Weaverse dashboard |
    | `rate_limited` | wait a minute, then retry with a new install command |

    Other statuses and network failures print the HTTP status or the unreachable origin.
- **Download:** the zip is held in memory and checked against `sha256` before anything is written. A mismatch aborts with nothing on disk.
- **Extraction:** the whole zip is rejected, with nothing written, when any entry is a symlink or hard link, or has an absolute path, a drive letter, a backslash or a `..` segment. Every write is checked to resolve inside the project folder.
  - Size: before anything is inflated, the central directory is read and the zip is rejected, with nothing written, when it declares more than 20,000 entries or more than 500 MB unpacked in total. Declared sizes are enforced while inflating.
  - Layout: a root `package.json` means the project is at the zip root. Otherwise, when every nested entry shares one top-level folder, that folder becomes the project root and loose root-level files beside it are skipped. `__MACOSX/` entries are ignored. Any entry whose name ends in `/` is a folder, even when the zip stores no mode bits for it.
  - A failure during extraction removes what was written.
- **Folder:** `--project-name`, else the theme handle. A non-empty folder needs `--force` (non-interactive) or a confirmation prompt, as in the template flow. A `--project-name` folder is checked before the pass is spent; the handle folder only after, because the handle comes from the response. The folder is emptied only after the download is verified.
- **Project ID:** `--project-id` (validated like the template flow) is checked before the pass is spent. Without it, an interactive run asks for it before the request (an empty answer skips it); a non-interactive run goes on without one. Builder's dashboard command includes `--project-id` when the merchant picked or just created a project.
- **Post-steps:** reuse the template flow.
  - `.env`: always written from `.env.example` (or from scratch when there is none) with a generated `SESSION_SECRET`, and `WEAVERSE_PROJECT_ID` when there is a project ID. Without one, `WEAVERSE_PROJECT_ID` stays as `.env.example` has it and the next steps say to set it.
  - Next steps: a partner theme's `.env.example` may have no demo store, so the steps list connecting the Shopify store (`npx shopify hydrogen env pull` or the Headless channel) before `dev`, instead of the template flow's "the demo store works out of the box".
  - Install and dev: `--no-install`, `--dev`/`--no-dev` and the prompts work as in the template flow. The package manager is Bun when the source ships `bun.lock`/`bun.lockb` (with the same Bun check), npm otherwise. The printed dev port comes from `--port` in the `dev` script, else 3000.
- **Non-goals:** storing the pass, retries, resuming a spent pass, Page Templates, theme release selection (the pass and the handle are bound to the live revision by Builder), fetching the template list from the catalog.
- **Release:** a minor version of `@weaverse/cli`; Builder's `/api/public/theme-source` (pass and handle) is already live.

## Acceptance

- `create --pass=<pass> --project-id=<id> --no-install --yes` against a Builder that returns a valid source creates `<handle>/` with the project files at its root and `.env` holding the project ID.
- Each error code prints its message and exits 1; a used or expired pass points to the dashboard.
- A checksum mismatch, a symlink entry or a traversal entry aborts with no project folder left behind and nothing written outside it.
- Root and single-folder zips both land at the project root.
- `--pass` with `--template`, an invalid `--project-id`, or a non-empty `--project-name` folder and no `--force`, fails without calling Builder.
- An interactive run without `--project-id` asks for it before calling Builder and writes the answer to `.env`; a run without any project ID still writes `.env` with a generated `SESSION_SECRET`.
- `--template=<free partner handle>` installs the published source; a paid handle prints the `not_free` message; `--template=<partner handle> --commit=<sha>` and a malformed handle fail without calling Builder.
- `--template=pilot` (and the other four) installs the published Portal release when there is one, shown by its `revisionId` in the `Source:` line; on `not_found`, a network error or a 5xx it installs the GitHub `main` archive and says why; `not_free` and `rate_limited` stop without GitHub; `--commit` downloads that GitHub commit without calling Builder.

## Approach

- `src/commands/create-from-pass.js`: the flow above; `create.js` dispatches to it when `--pass` is present or `--template` is not a Weaverse template.
- `src/utils/download.js`: `installTemplateSource` (Portal first, GitHub fallback, `--commit` straight to GitHub) for the Weaverse template flow. `requestThemeSource` throws `ThemeSourceError` with the endpoint `code` and HTTP `status` so the fallback rule reads codes, not messages.
- `src/utils/project-setup.js`: the overwrite confirmation, package-manager check and install/dev steps, moved out of `create.js` so both flows share them.
- `createEnvFile` tolerates a missing `.env.example` and a missing project ID.
- `getNextSteps` has a partner-theme branch (`template.partnerTheme`).

## Verification

- `__tests__/theme-source.test.js` with mocked `fetch` and in-memory zips (`__tests__/helpers/zip.js`): origin precedence, request shape, every error code, malformed success body, network failure, checksum match and mismatch, root and single-folder layout, `__MACOSX` and loose files, folder entries without mode bits, unsafe paths, symlinks, the entry-count and unpacked-size limits (with small injected limits), extraction cleanup, setup detection, the end-to-end flow (success, mismatch, flag conflict, non-empty folder), the handle request, `not_free`, a malformed handle and `--commit` with a handle (no request).
- `__tests__/template-source.test.js`: a published Weaverse template installs the Portal release (handle request, `.github` removed, revision in the `Source:` line); fallback to GitHub on `not_found`, a network error and a 5xx; `--commit` downloads only the GitHub commit; `not_free` and `rate_limited` stop without GitHub.
- A local run of the CLI against a stub Builder server: success with `.env`, a `used_pass` error and the `--template` conflict; an interactive run in a terminal answering the project ID prompt.
- A run of the built CLI against production: `--template=pilot --no-install --yes` while pilot is unpublished falls back to GitHub and says so.
