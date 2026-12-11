const AGENT_FILES = new Set(['agents.md', 'llms.txt', 'llms-full.txt'])
const UPSTREAM_TIMEOUT_MS = 5000
const SERVER_ERROR_STATUS = 500
const TOO_MANY_REQUESTS_STATUS = 429
const UNAUTHORIZED_STATUS = 401
const FORBIDDEN_STATUS = 403
// Workers runtimes (Oxygen, Cloudflare) send no User-Agent by default, and
// Shopify answers such requests with 403.
const USER_AGENT = 'Weaverse serveAgentsMd'
// Marks our own upstream fetch, so a Shopify redirect back to this route
// (when the storefront is the primary domain) doesn't fetch again. Anyone can
// send it, so a request that has it gets the short cache only.
const LOOP_HEADER = 'x-weaverse-agents-md'
const CACHE_CONTROL =
  'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400'
// For a file built after a transient failure, so a recovery shows up soon.
const SHORT_CACHE_CONTROL = 'public, max-age=60'

const SHOP_QUERY = `#graphql
  query WeaverseAgentsMd {
    shop {
      name
      description
      privacyPolicy { title handle }
      termsOfService { title handle }
      refundPolicy { title handle }
      shippingPolicy { title handle }
    }
  }
`

interface ShopPolicy {
  title: string
  handle: string
}

interface AgentsMdShop {
  name: string
  description?: string | null
  privacyPolicy?: ShopPolicy | null
  termsOfService?: ShopPolicy | null
  refundPolicy?: ShopPolicy | null
  shippingPolicy?: ShopPolicy | null
}

/**
 * The part of Hydrogen's Storefront API client that {@link serveAgentsMd}
 * uses. Hydrogen's `context.storefront` (React Router) and a client from
 * `createStorefrontClient` (Next.js) both fit.
 */
export interface AgentsMdStorefront {
  /** The store's own URL, such as `https://my-store.myshopify.com`. */
  storeUrl: string
  /** Runs a Storefront API GraphQL query. */
  graphql: (query: string) => Promise<unknown>
}

/** Options for {@link serveAgentsMd}. */
export interface ServeAgentsMdOptions {
  /** The incoming request for `/agents.md`, `/llms.txt` or `/llms-full.txt`. */
  request: Request
  /** The Storefront API client for the store. */
  storefront: AgentsMdStorefront
  /**
   * The storefront's public origin, such as `https://shop.example.com`, used
   * for every link in the file. Defaults to the origin of `request.url`; pass
   * it when a proxy in front of the app changes the request URL.
   */
  origin?: string
}

interface ShopifyAgentFile {
  /** Shopify's file with its links rewritten, when Shopify served one. */
  body?: string
  /** Whether Shopify failed (error, timeout, 401, 403, 429, 5xx) rather than declined. */
  failed: boolean
}

/**
 * Serves the store's agent instructions at `/agents.md`, `/llms.txt` and
 * `/llms-full.txt` on a headless storefront, as Markdown.
 *
 * Shopify generates these files for every Online Store, at the store's
 * primary Online Store domain. This returns Shopify's file with its URLs
 * pointing at the headless storefront instead. When Shopify doesn't serve the
 * file, as on a password-protected development store, it returns a smaller
 * file built from the Storefront API: the shop's name and description, how to
 * reach its UCP profile, the sitemap and its published policies. A file built
 * after a failure is cached for a minute only, so it is replaced soon.
 *
 * @param options - The request and the Storefront API client.
 * @returns A `text/markdown` response.
 *
 * @example
 * In a React Router theme, add the routes in `app/routes.ts`, such as
 * `route('agents.md', 'routes/agents-md.ts')` and
 * `route('llms.txt', 'routes/agents-md.ts', { id: 'llms-txt' })`, then:
 * ```ts
 * // app/routes/agents-md.ts
 * import type { LoaderFunctionArgs } from 'react-router'
 * import { serveAgentsMd } from '@weaverse/hydrogen/react-router'
 *
 * export function loader({ request, context }: LoaderFunctionArgs) {
 *   return serveAgentsMd({ request, storefront: context.storefront })
 * }
 * ```
 *
 * In a Next.js theme, add `app/agents.md/route.ts` and `app/llms.txt/route.ts`:
 * ```ts
 * import { serveAgentsMd } from '@weaverse/hydrogen/next/server'
 * import { getStorefront } from '@/lib/storefront'
 *
 * export function GET(request: Request) {
 *   return serveAgentsMd({ request, storefront: getStorefront() })
 * }
 * ```
 * @category Utilities
 */
export async function serveAgentsMd({
  request,
  storefront,
  origin: publicOrigin,
}: ServeAgentsMdOptions): Promise<Response> {
  let url = new URL(request.url)
  let { origin } = new URL(publicOrigin ?? url.origin)
  let requested = url.pathname.split('/').pop() ?? ''
  let file = AGENT_FILES.has(requested) ? requested : 'agents.md'

  let looped = request.headers.has(LOOP_HEADER)
  let { body, failed } = looped
    ? { body: undefined, failed: true }
    : await fetchShopifyAgentFile(storefront.storeUrl, file, origin)
  if (body === undefined) {
    let shop = await queryShop(storefront)
    body = buildAgentsMd(shop, origin)
    failed ||= !shop
  }

  return new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'cache-control': failed ? SHORT_CACHE_CONTROL : CACHE_CONTROL,
      // Tells the outer call that this is our own file, not Shopify's.
      ...(looped && { [LOOP_HEADER]: '1' }),
    },
  })
}

/**
 * Shopify's own file, with the Online Store's origins replaced by the
 * storefront's. No body when Shopify answers with anything but Markdown or
 * plain text, such as the password page of a development store.
 */
async function fetchShopifyAgentFile(
  storeUrl: string,
  file: string,
  origin: string
): Promise<ShopifyAgentFile> {
  try {
    let response = await fetch(new URL(`/${file}`, storeUrl), {
      headers: {
        accept: 'text/markdown, text/plain',
        'user-agent': USER_AGENT,
        [LOOP_HEADER]: '1',
      },
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
    let type = response.headers.get('content-type') ?? ''
    // Shopify redirected back to this route: build the file here instead.
    if (response.headers.has(LOOP_HEADER)) {
      await response.body?.cancel()
      return { failed: false }
    }
    if (!(response.ok && /^text\/(?:markdown|plain)\b/.test(type))) {
      await response.body?.cancel()
      let { status } = response
      // Blocked (401, 403), throttled (429) or down (5xx): a failure, so the
      // built file gets the short cache. A password page (200 HTML) declines.
      let failed =
        status === UNAUTHORIZED_STATUS ||
        status === FORBIDDEN_STATUS ||
        status === TOO_MANY_REQUESTS_STATUS ||
        status >= SERVER_ERROR_STATUS
      if (failed) {
        console.warn('[serveAgentsMd] Shopify agent file unavailable:', {
          status,
          url: response.url,
        })
      }
      return { failed }
    }
    // The store URL redirects to the primary Online Store domain, which is
    // where Shopify's file points its links.
    let upstreamOrigins = [new URL(storeUrl).origin]
    if (response.url) {
      upstreamOrigins.push(new URL(response.url).origin)
    }
    // One pass, so a replaced origin is never matched again, and only whole
    // hostnames: `shop.example.com` must not match `shop.example.com.br`.
    let pattern = new RegExp(
      `(?:${upstreamOrigins.map(escapeRegExp).join('|')})(?![\\w-]|\\.[\\w-]|:\\d)`,
      'g'
    )
    return {
      body: (await response.text()).replace(pattern, origin),
      failed: false,
    }
  } catch (error) {
    console.warn('[serveAgentsMd] Shopify agent file unavailable:', { error })
    return { failed: true }
  }
}

async function queryShop(
  storefront: AgentsMdStorefront
): Promise<AgentsMdShop | null> {
  try {
    let result = await storefront.graphql(SHOP_QUERY)
    return (
      (result as { data?: { shop?: AgentsMdShop } } | null)?.data?.shop ?? null
    )
  } catch (error) {
    console.error('[serveAgentsMd] Failed to query the shop:', { error })
    return null
  }
}

function buildAgentsMd(shop: AgentsMdShop | null, origin: string): string {
  let name = shop?.name || new URL(origin).hostname
  let policies = [
    shop?.privacyPolicy,
    shop?.termsOfService,
    shop?.refundPolicy,
    shop?.shippingPolicy,
  ].filter((policy): policy is ShopPolicy => Boolean(policy?.handle))

  let sections = [
    `# Agent Instructions — ${name}`,
    shop?.description?.trim(),
    `You can browse products and shop at ${name}'s online store, ${origin}, on your user's behalf.`,
    [
      '## UCP integration',
      '',
      'This store implements the [Universal Commerce Protocol](https://ucp.dev) for product discovery, carts, and checkout.',
      '',
      `1. **Discover the store** — \`GET ${origin}/.well-known/ucp\` returns its UCP profile, including capabilities and service endpoints.`,
      '2. **Discover available tools** — Connect to the MCP endpoint advertised in the profile and use `tools/list` to retrieve available tools and their schemas.',
      '3. **Shop** — Use those tools to find products, manage carts, prepare checkout, and complete buyer-authorized purchases. Place orders and submit payment only with the buyer’s authorization.',
    ].join('\n'),
    [
      '## Read-only browsing',
      '',
      `- Discover public URLs through \`${origin}/sitemap.xml\`.`,
      '- Read product pages at `/products/{handle}`.',
      '- Browse collections at `/collections/all` or `/collections/{handle}`.',
    ].join('\n'),
    policies.length > 0 &&
      [
        '## Store Policies',
        ...policies.map(
          ({ title, handle }) => `- **${title}**: ${origin}/policies/${handle}`
        ),
      ].join('\n'),
  ]

  return `${sections.filter(Boolean).join('\n\n')}\n`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
