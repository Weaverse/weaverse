/**
 * Build-time component manifest generation, re-exported from
 * `@weaverse/schema/manifest` so a theme's build scripts and Weaverse tooling
 * reach it through `@weaverse/hydrogen`, at the schema version this package
 * pins. Storefront code never imports this entry, and no runtime entry
 * re-exports it.
 *
 * @packageDocumentation
 */

export { generateComponentManifest } from '@weaverse/schema/manifest'
