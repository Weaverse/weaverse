# @weaverse/cli

Create a Weaverse storefront project from a Weaverse template or a partner theme, and migrate themes to new SDK majors.

## Create a project

```sh
npx @weaverse/cli@latest create                                            # Interactive
npx @weaverse/cli@latest create --template=pilot --project-id=<project-id>  # Weaverse template
npx @weaverse/cli@latest create --template=<handle> --project-id=<project-id> # Free partner theme
npx @weaverse/cli@latest create --pass=<pass> --project-id=<project-id>     # Licensed partner theme
```

### Where the source comes from

|`--template` value|Source|
|---|---|
|`pilot`, `naturelle`, `aspen`, `maison`, `forward`|The release published on Weaverse, the same source the dashboard installs. While a template is not published yet, or when Weaverse can't be reached or answers 5xx, its GitHub `main` branch is downloaded instead. A gray `Source:` line says which one was used.|
|A Weaverse template with `--commit=<sha>`|That commit from the template's GitHub repository. Weaverse is not asked.|
|Any other handle (lowercase letters, digits, hyphens)|The published source of that free partner theme from [weaverse.io/themes](https://weaverse.io/themes). Paid themes are installed with `--pass` from the Weaverse dashboard. `--commit` is refused.|

Every Weaverse source is checked against its SHA-256 before anything is written, and unpacked only inside the project folder.

### Options

|Option|Description|
|---|---|
|`--template <name>`|Weaverse template name or free partner theme handle|
|`--pass <pass>`|One-time install pass for a licensed partner theme, from your Weaverse dashboard (instead of `--template`)|
|`--project-id <id>`|Your Weaverse project ID, written to `.env`|
|`--project-name <name>`|Project folder name|
|`--commit <sha>`|GitHub commit of a Weaverse template (skips the Weaverse release)|
|`--no-install`|Don't install dependencies or start the dev server|
|`--dev`|Start the dev server after install|
|`--yes`, `-y`|Never prompt; fail fast on missing required options (also when there is no TTY or `CI` is set)|
|`--force`, `-f`|Overwrite the project folder if it already exists|

Run `npx @weaverse/cli@latest --help` for the full list.

## Migrate a theme

```sh
npx @weaverse/cli@latest migrate v6 [--dir <path>] [--dry-run]
```

Rewrites a theme for `@weaverse/hydrogen` 6.
