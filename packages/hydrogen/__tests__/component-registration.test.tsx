import { Weaverse } from '@weaverse/react'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type * as ReactRouter from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createWeaverseNextClient,
  WeaverseNextProvider,
  WeaverseNextRenderer,
} from '../src/next/index'
import { WeaverseNextItem } from '../src/next/item'
import type { WeaverseComponent, WeaverseLoaderData } from '../src/types'
import {
  WeaverseHydrogenItem,
  WeaverseHydrogenRoot,
  withWeaverse,
} from '../src/WeaverseHydrogenRoot'

vi.mock('@weaverse/core', () => import('../../core/src/index'))
vi.mock('@weaverse/react', () => import('../../react/src/index'))

vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactRouter>()),
  useLoaderData: () => undefined,
  useLocation: () => ({ pathname: '/', search: '' }),
  useMatches: () => [],
  useNavigate: () => vi.fn(),
  useNavigation: () => ({ state: 'idle' }),
  useRevalidator: () => ({ revalidate: vi.fn() }),
  useRouteLoaderData: () => undefined,
}))

function makeSection(type: string, version: string) {
  return {
    default: (props: { heading: string }) => (
      <p>{`${version} markup, ${props.heading}`}</p>
    ),
    schema: {
      type,
      title: type,
      settings: [
        {
          group: 'Content',
          inputs: [
            {
              type: 'text',
              name: 'heading',
              defaultValue: `${version} schema`,
            },
          ],
        },
      ],
    },
    loader: () => `${version} loader`,
  } as unknown as WeaverseComponent
}

function makePage(type: string) {
  return { id: 'page', rootId: 'item', items: [{ id: 'item', type }] }
}

let Layout = withWeaverse(({ children }: { children: ReactNode }) => (
  <main>{children}</main>
))

function renderReactRouter(components: WeaverseComponent[], type: string) {
  Weaverse.ItemConstructor = WeaverseHydrogenItem
  let data = {
    configs: {
      projectId: 'project',
      requestInfo: { pathname: '/', search: '' },
    },
    page: makePage(type),
    project: { id: 'project' },
  } as unknown as WeaverseLoaderData
  return renderToStaticMarkup(
    <Layout>
      <WeaverseHydrogenRoot components={components} data={data} />
    </Layout>
  )
}

function renderNext(components: WeaverseComponent[], type: string) {
  Weaverse.ItemConstructor = WeaverseNextItem
  let client = createWeaverseNextClient({
    projectId: 'project',
    components: components as never,
  })
  return renderToStaticMarkup(
    <WeaverseNextProvider client={client}>
      <WeaverseNextRenderer data={{ page: makePage(type) }} />
    </WeaverseNextProvider>
  )
}

describe.each([
  ['react_router', renderReactRouter],
  ['next', renderNext],
])('%s component registration', (_, render) => {
  function loadPage(components: WeaverseComponent[], type: string) {
    let html = render(components, type)
    let text = /<p>(?<text>[^<]*)</.exec(html)?.groups?.text
    return `${text}, ${Weaverse.elementRegistry.get(type).loader?.()}`
  }

  beforeEach(() => {
    Weaverse.elementRegistry.delete('main')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('should_serve_the_edited_section_when_developing', () => {
    vi.stubEnv('NODE_ENV', 'development')
    loadPage([makeSection('edited', 'old')], 'edited')

    let page = loadPage([makeSection('edited', 'new')], 'edited')

    expect(page).toBe('new markup, new schema, new loader')
  })

  it('should_serve_the_latest_edit_when_an_older_request_renders_last', () => {
    vi.stubEnv('NODE_ENV', 'development')
    let latest = [makeSection('raced', 'latest')]
    loadPage([makeSection('raced', 'first')], 'raced')
    loadPage(latest, 'raced')
    loadPage([makeSection('raced', 'second')], 'raced')

    let page = loadPage(latest, 'raced')

    expect(page).toBe('latest markup, latest schema, latest loader')
  })

  it.each(['production', undefined])(
    'should_keep_the_first_definition_when_NODE_ENV_is_%s',
    (environment) => {
      let type = `released-${environment}`
      vi.stubEnv('NODE_ENV', environment)
      loadPage([makeSection(type, 'first')], type)

      let page = loadPage([makeSection(type, 'second')], type)

      expect(page).toBe('first markup, first schema, first loader')
    }
  )

  it.each(['development', 'production'])(
    'should_keep_the_theme_component_over_a_default_when_in_%s',
    (environment) => {
      vi.stubEnv('NODE_ENV', environment)
      loadPage([makeSection('main', 'theme')], 'main')

      let page = loadPage([makeSection('other', 'other')], 'main')

      expect(page).toBe('theme markup, theme schema, theme loader')
    }
  )

  it.each(['development', 'production'])(
    'should_use_the_first_entry_when_a_list_repeats_a_type_in_%s',
    (environment) => {
      let type = `repeated-${environment}`
      vi.stubEnv('NODE_ENV', environment)

      let page = loadPage(
        [makeSection(type, 'first'), makeSection(type, 'second')],
        type
      )

      expect(page).toBe('first markup, first schema, first loader')
    }
  )
})
