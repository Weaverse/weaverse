import type { ThemeRoutePageType, ThemeRoutes } from '@weaverse/schema'

/** Hydrogen's standard route names and the Studio page types they serve. */
const PAGE_TYPES: Record<string, ThemeRoutePageType> = {
  product: 'PRODUCT',
  collection: 'COLLECTION',
  collectionList: 'COLLECTION_LIST',
  page: 'PAGE',
  blog: 'BLOG',
  article: 'ARTICLE',
}

/**
 * Builds a theme schema's `routes` from Hydrogen's route templates, so a theme
 * declares its paths once.
 *
 * A template with a param Studio does not know is left out, and Studio uses
 * Shopify's own path for that page type.
 *
 * @param templates The result of Hydrogen's `defineShopifyRouteTemplates`.
 * @param overrides Routes Hydrogen has no template for, or that differ from it.
 * @example
 * ```ts
 * routes: toThemeRoutes(ROUTE_TEMPLATES, {
 *   ALL_PRODUCTS: '/shop',
 *   ARTICLE: '/journal/:handle',
 * })
 * ```
 *
 * @category Utilities
 */
export function toThemeRoutes(
  templates: Record<string, string | undefined>,
  overrides?: ThemeRoutes
): ThemeRoutes {
  let routes: ThemeRoutes = {}
  for (let [name, pageType] of Object.entries(PAGE_TYPES)) {
    let path = templates[name]
      ?.replace(`:${name}Handle`, ':handle')
      .replace(':blogHandle', ':blog')
    if (path && !/:(?!(?:handle|blog)(?:\/|$))/.test(path)) {
      routes[pageType] = path
    }
  }
  return { ...routes, ...overrides }
}
