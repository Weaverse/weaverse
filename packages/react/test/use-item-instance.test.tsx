import { Weaverse, WeaverseItemStore } from '@weaverse/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WeaverseContext, WeaverseItemContext } from '../src/context'
import { useItemInstance } from '../src/hooks'

type Lookup = Parameters<typeof useItemInstance>[0]

function createPage(items: Array<{ id: string; type: string }>) {
  let weaverse = new Weaverse({ data: { id: 'page', items } } as any)
  for (let item of items) {
    Weaverse.itemInstances.set(item.id, new WeaverseItemStore(item, weaverse))
  }
  return weaverse
}

/** The ID `useItemInstance(lookup)` finds from inside the `current` item. */
function findId(weaverse: Weaverse, lookup?: Lookup) {
  let found: string | null = null
  function Probe() {
    found = useItemInstance(lookup)?._id ?? null
    return null
  }
  renderToStaticMarkup(
    <WeaverseContext.Provider value={weaverse}>
      <WeaverseItemContext.Provider value={{ id: 'current', parentId: '' }}>
        <Probe />
      </WeaverseItemContext.Provider>
    </WeaverseContext.Provider>
  )
  return found
}

let log: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  Weaverse.ItemConstructor = WeaverseItemStore
  Weaverse.itemInstances.clear()
  log = vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  Weaverse.itemInstances.clear()
  vi.restoreAllMocks()
})

describe('useItemInstance', () => {
  it('should_find_the_same_item_when_given_an_id_string_or_object', () => {
    let page = createPage([
      { id: 'current', type: 'toolbar' },
      { id: 'filters-1', type: 'filters' },
    ])

    let ids = [
      findId(page),
      findId(page, 'filters-1'),
      findId(page, { id: 'filters-1' }),
    ]

    expect(ids).toEqual(['current', 'filters-1', 'filters-1'])
  })

  it('should_return_the_first_item_of_the_current_page_when_given_a_type', () => {
    createPage([{ id: 'other-page-filters', type: 'filters' }])
    let page = createPage([
      { id: 'current', type: 'toolbar' },
      { id: 'filters-1', type: 'filters' },
      { id: 'filters-2', type: 'filters' },
    ])

    let id = findId(page, { type: 'filters' })

    expect(id).toBe('filters-1')
  })

  it('should_return_null_without_logging_when_the_page_lacks_the_type', () => {
    createPage([{ id: 'other-page-filters', type: 'filters' }])
    let page = createPage([{ id: 'current', type: 'toolbar' }])

    let id = findId(page, { type: 'filters' })

    expect({ id, logs: log.mock.calls.length }).toEqual({ id: null, logs: 0 })
  })

  it('should_log_and_return_null_when_an_id_is_unknown', () => {
    let page = createPage([{ id: 'current', type: 'toolbar' }])

    let id = findId(page, 'missing')

    expect({ id, logs: log.mock.calls }).toEqual({
      id: null,
      logs: [['Item instance missing not found']],
    })
  })
})
