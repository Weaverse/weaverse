// @vitest-environment happy-dom
import type * as WeaverseReact from '@weaverse/react'
import { Weaverse } from '@weaverse/react'
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type * as ReactRouter from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WeaverseHydrogen } from '../src/internal'
import type { WeaverseComponent, WeaverseLoaderData } from '../src/types'
import { WeaverseHydrogenRoot, withWeaverse } from '../src/WeaverseHydrogenRoot'

vi.mock('@weaverse/react', async (importOriginal) => ({
  ...(await importOriginal<typeof WeaverseReact>()),
  // The Studio bridge script never loads in tests.
  loadScript: vi.fn(() => new Promise(() => {})),
}))

vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactRouter>()),
  useLoaderData: () => undefined,
  useLocation: () => window.location,
  useMatches: () => [],
  useNavigate: () => vi.fn(),
  useNavigation: () => ({ state: 'idle' }),
  useRevalidator: () => ({ revalidate: vi.fn() }),
  useRouteLoaderData: () => undefined,
}))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const TITLE = {
  default: ({ text }: { text: string }) => <h2>{text}</h2>,
  schema: {
    type: 'rebind-title',
    title: 'Title',
    settings: [{ group: 'Content', inputs: [{ type: 'text', name: 'text' }] }],
  },
} as unknown as WeaverseComponent
const COMPONENTS = [TITLE]

let Layout = withWeaverse(({ children }: { children: ReactNode }) => (
  <main>{children}</main>
))

/** Loader payload of a translated page, as Studio's preview receives it. */
function makePage(pageId: string, itemId: string) {
  return {
    configs: {
      isDesignMode: true,
      projectId: 'project-1',
      weaverseHost: 'https://studio.weaverse.test',
      requestInfo: {
        pathname: window.location.pathname,
        search: window.location.search,
      },
    },
    page: {
      id: pageId,
      rootId: itemId,
      items: [{ id: itemId, type: 'rebind-title', data: { text: 'Hello' } }],
      translationMap: {},
      translationLocale: 'fr-fr',
      translationLanguageId: 'lang-fr',
    },
    project: { id: 'project-1' },
  } as unknown as WeaverseLoaderData
}

function getRuntime(pageId: string) {
  let runtimeWindow = window as unknown as {
    __weaverses: Record<string, WeaverseHydrogen>
  }
  return runtimeWindow.__weaverses[pageId]
}

let container: HTMLElement
let root: Root

function renderPage(url: string, pageId = 'product') {
  window.history.replaceState(null, '', url)
  return act(async () => {
    root.render(
      <Layout>
        <WeaverseHydrogenRoot
          components={COMPONENTS}
          data={makePage(pageId, 'title')}
        />
      </Layout>
    )
  })
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
  Reflect.deleteProperty(window, '__weaverses')
  Weaverse.itemInstances.clear()
})

describe('URL change on the same page', () => {
  it('should_show_a_translation_edit_when_made_after_the_url_changed', async () => {
    await renderPage('/products/jacket?Size=S')
    await renderPage('/products/jacket?Size=M')

    await act(async () => {
      getRuntime('product').updateTranslation(
        'title',
        'text',
        'Hello',
        'Bonjour'
      )
    })

    expect(container.querySelector('h2')?.textContent).toBe('Bonjour')
  })

  it('should_show_the_restored_draft_when_studio_sends_it_after_the_url_changed', async () => {
    await renderPage('/products/jacket?Size=S')
    await renderPage('/products/jacket?Size=M')

    await act(async () => {
      getRuntime('product').setTranslationSidecar(
        {
          title: {
            text: { originalValue: 'Hello', translatedValue: 'Salut' },
          },
        },
        'fr-fr',
        'lang-fr'
      )
    })

    expect(container.querySelector('h2')?.textContent).toBe('Salut')
  })

  it('should_show_a_translation_edit_when_returning_to_a_page_that_shares_a_section', async () => {
    await renderPage('/products/jacket')
    await renderPage('/pages/about', 'about')
    await renderPage('/products/jacket')

    await act(async () => {
      getRuntime('product').updateTranslation(
        'title',
        'text',
        'Hello',
        'Bonjour'
      )
    })

    expect(container.querySelector('h2')?.textContent).toBe('Bonjour')
  })

  it('should_show_a_layout_translation_edit_when_the_page_inside_shares_its_section', async () => {
    await act(async () => {
      root.render(
        <Layout>
          <WeaverseHydrogenRoot
            components={COMPONENTS}
            data={makePage('layout', 'title')}
          />
          <WeaverseHydrogenRoot
            components={COMPONENTS}
            data={makePage('product', 'title')}
          />
        </Layout>
      )
    })

    await act(async () => {
      getRuntime('layout').updateTranslation(
        'title',
        'text',
        'Hello',
        'Bonjour'
      )
    })

    let texts = [...container.querySelectorAll('h2')].map((h) => h.textContent)
    expect(texts).toEqual(['Bonjour', 'Bonjour'])
  })

  it('should_restore_the_draft_of_an_unpublished_section_when_the_url_changed', async () => {
    await renderPage('/products/jacket?Size=S')
    // Studio registers a new section that the page payload doesn't have yet.
    let section = getRuntime('product').createItemInstance({
      id: 'unpublished',
      type: 'rebind-title',
      text: 'Hello',
    })
    await renderPage('/products/jacket?Size=M')

    getRuntime('product').setTranslationSidecar(
      {
        unpublished: {
          text: { originalValue: 'Hello', translatedValue: 'Salut' },
        },
      },
      'fr-fr',
      'lang-fr'
    )

    expect(section.getSnapShot().text).toBe('Salut')
  })

  it('should_keep_the_same_item_store_when_the_url_changes', async () => {
    await renderPage('/products/jacket?Size=S')
    let store = getRuntime('product').itemInstances.get('title')

    await renderPage('/products/jacket?Size=M')

    expect(getRuntime('product').itemInstances.get('title')).toBe(store)
  })

  it('should_leave_items_of_another_page_on_their_runtime_when_the_url_changes', async () => {
    let layoutRoot = createRoot(document.createElement('div'))
    await act(async () => {
      layoutRoot.render(
        <Layout>
          <WeaverseHydrogenRoot
            components={COMPONENTS}
            data={makePage('layout', 'layout-title')}
          />
        </Layout>
      )
    })
    await renderPage('/products/jacket?Size=S')

    await renderPage('/products/jacket?Size=M')

    let layout = getRuntime('layout')
    expect(layout.itemInstances.get('layout-title')?.weaverse).toBe(layout)
    act(() => layoutRoot.unmount())
  })
})
