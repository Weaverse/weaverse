import { defineShopifyRouteTemplates } from '@shopify/hydrogen'
import { describe, expect, it } from 'vitest'
import { toThemeRoutes } from '../src/utils/theme-routes'

describe('toThemeRoutes', () => {
  it('should_convert_hydrogen_templates_to_studio_patterns', () => {
    // Arrange
    let templates = defineShopifyRouteTemplates({
      collection: '/shop/:collectionHandle',
      collectionList: '/categories',
      blog: '/archive/:blogHandle',
      article: '/blogs/:blogHandle/:articleHandle',
    })

    // Act
    let routes = toThemeRoutes(templates, { ALL_PRODUCTS: '/shop' })

    // Assert
    expect(routes).toMatchObject({
      ALL_PRODUCTS: '/shop',
      COLLECTION: '/shop/:handle',
      COLLECTION_LIST: '/categories',
      BLOG: '/archive/:handle',
      ARTICLE: '/blogs/:blog/:handle',
    })
  })

  it('should_prefer_overrides', () => {
    // Act
    let routes = toThemeRoutes(
      { article: '/blogs/:blogHandle/:articleHandle' },
      { ARTICLE: '/journal/:handle' }
    )

    // Assert
    expect(routes).toEqual({ ARTICLE: '/journal/:handle' })
  })

  it('should_leave_out_templates_studio_cannot_fill', () => {
    // Act
    let routes = toThemeRoutes({ product: '/p/:productId' })

    // Assert
    expect(routes).toEqual({})
  })
})
