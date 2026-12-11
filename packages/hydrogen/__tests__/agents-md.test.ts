import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { serveAgentsMd } from '../src/agents-md'

const STORE_URL = 'https://demo.myshopify.com'
const ORIGIN = 'https://demo.example.com'

function createStorefront(shop: unknown = null) {
  return {
    storeUrl: STORE_URL,
    graphql: vi.fn().mockResolvedValue({ data: { shop } }),
  }
}

function upstream(body: string, contentType: string, url: string) {
  let response = new Response(body, {
    headers: { 'content-type': contentType },
  })
  Object.defineProperty(response, 'url', { value: url })
  return response
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('serveAgentsMd', () => {
  it('should_point_Shopify_file_links_at_the_storefront_when_Shopify_serves_it', async () => {
    // Arrange
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          upstream(
            'Shop at https://shop.example.com and GET https://shop.example.com/.well-known/ucp',
            'text/markdown; charset=utf-8',
            'https://shop.example.com/agents.md'
          )
        )
    )

    // Act
    let response = await serveAgentsMd({
      request: new Request(`${ORIGIN}/agents.md`),
      storefront: createStorefront(),
    })

    // Assert
    expect(await response.text()).toBe(
      `Shop at ${ORIGIN} and GET ${ORIGIN}/.well-known/ucp`
    )
  })

  it('should_rewrite_each_link_once_when_the_storefront_origin_extends_the_Online_Store_origin', async () => {
    // Arrange
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          upstream(
            `${STORE_URL}/products/a https://shop.example.com/products/b https://shop.example.com.br/c at https://shop.example.com.`,
            'text/markdown',
            'https://shop.example.com/agents.md'
          )
        )
    )

    // Act
    let response = await serveAgentsMd({
      request: new Request('https://shop.example.com.au/agents.md'),
      storefront: createStorefront(),
    })

    // Assert
    expect(await response.text()).toBe(
      'https://shop.example.com.au/products/a https://shop.example.com.au/products/b https://shop.example.com.br/c at https://shop.example.com.au.'
    )
  })

  it('should_build_the_file_from_the_shop_when_Shopify_returns_the_password_page', async () => {
    // Arrange
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          upstream(
            '<html>password</html>',
            'text/html; charset=utf-8',
            `${STORE_URL}/password`
          )
        )
    )
    let storefront = createStorefront({
      name: 'Demo Store',
      description: 'Furniture for small spaces.',
      privacyPolicy: { title: 'Privacy policy', handle: 'privacy-policy' },
      termsOfService: null,
      refundPolicy: { title: 'Refund policy', handle: 'refund-policy' },
      shippingPolicy: null,
    })

    // Act
    let response = await serveAgentsMd({
      request: new Request(`${ORIGIN}/llms.txt`),
      storefront,
    })

    // Assert
    expect(await response.text()).toMatchInlineSnapshot(`
      "# Agent Instructions — Demo Store

      Furniture for small spaces.

      You can browse products and shop at Demo Store's online store, https://demo.example.com, on your user's behalf.

      ## UCP integration

      This store implements the [Universal Commerce Protocol](https://ucp.dev) for product discovery, carts, and checkout.

      1. **Discover the store** — \`GET https://demo.example.com/.well-known/ucp\` returns its UCP profile, including capabilities and service endpoints.
      2. **Discover available tools** — Connect to the MCP endpoint advertised in the profile and use \`tools/list\` to retrieve available tools and their schemas.
      3. **Shop** — Use those tools to find products, manage carts, prepare checkout, and complete buyer-authorized purchases. Place orders and submit payment only with the buyer’s authorization.

      ## Read-only browsing

      - Discover public URLs through \`https://demo.example.com/sitemap.xml\`.
      - Read product pages at \`/products/{handle}\`.
      - Browse collections at \`/collections/all\` or \`/collections/{handle}\`.

      ## Store Policies
      - **Privacy policy**: https://demo.example.com/policies/privacy-policy
      - **Refund policy**: https://demo.example.com/policies/refund-policy
      "
    `)
  })

  it('should_fetch_the_requested_file_from_Shopify_when_the_path_is_llms_txt', async () => {
    // Arrange
    let fetchMock = vi
      .fn()
      .mockResolvedValue(upstream('', 'text/markdown', `${STORE_URL}/llms.txt`))
    vi.stubGlobal('fetch', fetchMock)

    // Act
    await serveAgentsMd({
      request: new Request(`${ORIGIN}/llms.txt`),
      storefront: createStorefront(),
    })

    // Assert
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${STORE_URL}/llms.txt`)
  })

  it('should_cache_briefly_when_Shopify_fails', async () => {
    // Arrange
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('timeout')))

    // Act
    let response = await serveAgentsMd({
      request: new Request(`${ORIGIN}/agents.md`),
      storefront: createStorefront({ name: 'Demo Store' }),
    })

    // Assert
    expect(response.headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('should_cache_long_when_a_development_store_declines_and_the_shop_loads', async () => {
    // Arrange
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          upstream(
            '<html>password</html>',
            'text/html',
            `${STORE_URL}/password`
          )
        )
    )

    // Act
    let response = await serveAgentsMd({
      request: new Request(`${ORIGIN}/agents.md`),
      storefront: createStorefront({ name: 'Demo Store' }),
    })

    // Assert
    expect(response.headers.get('cache-control')).toContain('s-maxage=3600')
  })

  it('should_link_the_given_origin_when_one_is_passed', async () => {
    // Arrange
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          upstream(
            `${STORE_URL}/products/a`,
            'text/markdown',
            `${STORE_URL}/agents.md`
          )
        )
    )

    // Act
    let response = await serveAgentsMd({
      request: new Request('http://internal:3000/agents.md'),
      storefront: createStorefront(),
      origin: 'https://shop.example.com/',
    })

    // Assert
    expect(await response.text()).toBe('https://shop.example.com/products/a')
  })

  it('should_fetch_Shopify_once_when_Shopify_redirects_back_to_the_storefront', async () => {
    // Arrange
    let storefront = createStorefront({ name: 'Demo Store' })
    let fetchMock = vi.fn((_url: URL, init: RequestInit) =>
      serveAgentsMd({
        request: new Request(`${ORIGIN}/agents.md`, { headers: init.headers }),
        storefront,
      })
    )
    vi.stubGlobal('fetch', fetchMock)

    // Act
    let response = await serveAgentsMd({
      request: new Request(`${ORIGIN}/agents.md`),
      storefront,
    })

    // Assert
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await response.text()).toContain('# Agent Instructions — Demo Store')
  })

  it('should_cache_briefly_when_Shopify_redirects_back_and_the_shop_query_fails', async () => {
    // Arrange
    let storefront = {
      storeUrl: STORE_URL,
      graphql: vi.fn().mockRejectedValue(new Error('down')),
    }
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: URL, init: RequestInit) =>
        serveAgentsMd({
          request: new Request(`${ORIGIN}/agents.md`, {
            headers: init.headers,
          }),
          storefront,
        })
      )
    )

    // Act
    let response = await serveAgentsMd({
      request: new Request(`${ORIGIN}/agents.md`),
      storefront,
    })

    // Assert
    expect(response.headers.get('cache-control')).toBe('public, max-age=60')
    expect(response.headers.has('x-weaverse-agents-md')).toBe(false)
  })

  it('should_cache_briefly_when_Shopify_blocks_the_request', async () => {
    // Arrange
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('Access denied', {
          status: 403,
          headers: { 'content-type': 'text/html' },
        })
      )
    )

    // Act
    let response = await serveAgentsMd({
      request: new Request(`${ORIGIN}/agents.md`),
      storefront: createStorefront({ name: 'Demo Store' }),
    })

    // Assert
    expect(response.headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('should_cache_briefly_when_Shopify_rate_limits', async () => {
    // Arrange
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response('rate limited', {
          status: 429,
          headers: { 'content-type': 'text/plain' },
        })
      )
    )

    // Act
    let response = await serveAgentsMd({
      request: new Request(`${ORIGIN}/agents.md`),
      storefront: createStorefront({ name: 'Demo Store' }),
    })

    // Assert
    expect(response.headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('should_send_a_User_Agent_when_fetching_Shopify_file', async () => {
    // Arrange
    let fetchMock = vi
      .fn()
      .mockResolvedValue(
        upstream('', 'text/markdown', `${STORE_URL}/agents.md`)
      )
    vi.stubGlobal('fetch', fetchMock)

    // Act
    await serveAgentsMd({
      request: new Request(`${ORIGIN}/agents.md`),
      storefront: createStorefront(),
    })

    // Assert
    expect(fetchMock.mock.calls[0][1].headers['user-agent']).toBeTruthy()
  })

  it('should_cache_briefly_when_the_request_has_the_loop_header', async () => {
    // Arrange
    let fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    // Act
    let response = await serveAgentsMd({
      request: new Request(`${ORIGIN}/agents.md`, {
        headers: { 'x-weaverse-agents-md': '1' },
      }),
      storefront: createStorefront({ name: 'Demo Store' }),
    })

    // Assert
    expect(fetchMock).not.toHaveBeenCalled()
    expect(response.headers.get('cache-control')).toBe('public, max-age=60')
  })
})
