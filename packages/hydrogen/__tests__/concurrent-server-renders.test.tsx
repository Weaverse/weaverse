import { useChildInstances, useItemInstance, Weaverse } from '@weaverse/react'
import { type ReactNode, Suspense, use } from 'react'
import { renderToReadableStream } from 'react-dom/server'
import type * as ReactRouter from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import {
  createWeaverseNextClient,
  WeaverseNextProvider,
  WeaverseNextRenderer,
  WeaverseNextRootProvider,
} from '../src/next/index'
import { WeaverseNextItem } from '../src/next/item'
import type { WeaverseComponent, WeaverseLoaderData } from '../src/types'
import {
  WeaverseHydrogenItem,
  WeaverseHydrogenRoot,
  withWeaverse,
} from '../src/WeaverseHydrogenRoot'

// Workspace packages resolve to their published versions, so without these the
// test would not run this repository's core and react code.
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

/** Deferred data each page waits for, keyed by its `waitFor` setting. */
const DEFERRED: Record<string, Promise<unknown>> = {}

function makeComponent(type: string, component: unknown) {
  return {
    default: component,
    schema: { type, title: type, settings: [] },
  } as unknown as WeaverseComponent
}

/** Renders its children, and what the item hooks return, after its data. */
function AfterData(props: { waitFor: string; children?: ReactNode }) {
  use(DEFERRED[props.waitFor])
  let byId = useItemInstance('title')
  let [child] = useChildInstances()
  return (
    <>
      {props.children}
      <p>{`by id: ${byId?.data.text}`}</p>
      <p>{`child: ${child?.data.text}`}</p>
    </>
  )
}

const COMPONENTS = [
  makeComponent('look', (props: { waitFor: string; children?: ReactNode }) => (
    <Suspense>
      <AfterData waitFor={props.waitFor}>{props.children}</AfterData>
    </Suspense>
  )),
  makeComponent('title', (props: { text: string }) => <h2>{props.text}</h2>),
]

function makePage(text: string) {
  return {
    id: 'page',
    rootId: 'look',
    items: [
      {
        id: 'look',
        type: 'look',
        data: { waitFor: text },
        children: [{ id: 'title' }],
      },
      { id: 'title', type: 'title', data: { text } },
    ],
  }
}

let Layout = withWeaverse(({ children }: { children: ReactNode }) => (
  <main>{children}</main>
))

function renderReactRouter(text: string) {
  Weaverse.ItemConstructor = WeaverseHydrogenItem
  let data = {
    configs: {
      projectId: 'project',
      requestInfo: { pathname: '/', search: '' },
    },
    page: makePage(text),
    project: { id: 'project' },
  } as unknown as WeaverseLoaderData
  return renderToReadableStream(
    <Layout>
      <WeaverseHydrogenRoot components={COMPONENTS} data={data} />
    </Layout>
  )
}

function renderNext(text: string) {
  Weaverse.ItemConstructor = WeaverseNextItem
  let client = createWeaverseNextClient({
    projectId: 'project',
    components: COMPONENTS as never,
  })
  return renderToReadableStream(
    <WeaverseNextRootProvider>
      <WeaverseNextProvider client={client}>
        <WeaverseNextRenderer data={{ page: makePage(text) }} />
      </WeaverseNextProvider>
    </WeaverseNextRootProvider>
  )
}

/** Text of each element the suspended section renders. */
async function readTexts(stream: ReadableStream) {
  let html = await new Response(stream).text()
  return [...html.matchAll(/<(?:h2|p)>([^<]*)</g)].map(([, text]) => text)
}

describe('concurrent server renders', () => {
  it.each([
    ['react_router', renderReactRouter],
    ['next', renderNext],
  ])(
    'should_keep_each_page_on_its_own_data_when_%s_renders_overlap',
    async (_, render) => {
      let releaseEnglish = Promise.withResolvers<null>()
      DEFERRED.English = releaseEnglish.promise
      DEFERRED.French = Promise.resolve()

      let english = await render('English')
      let frenchTexts = await readTexts(await render('French'))
      releaseEnglish.resolve(null)
      let englishTexts = await readTexts(english)

      expect({ englishTexts, frenchTexts }).toEqual({
        englishTexts: ['English', 'by id: English', 'child: English'],
        frenchTexts: ['French', 'by id: French', 'child: French'],
      })
    }
  )
})
