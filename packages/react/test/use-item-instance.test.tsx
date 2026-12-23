import { Weaverse, WeaverseItemStore } from '@weaverse/core'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WeaverseContext, WeaverseItemContext } from '../src/context'
import { useItemInstance } from '../src/hooks'

type Lookup = Parameters<typeof useItemInstance>[0]

/** A page whose root renders `items` in order, registered like the runtime. */
function createPage(rootId: string, items: { id: string; type: string }[]) {
  let children = items.map(({ id }) => ({ id }))
  let root = { id: rootId, type: 'main', children }
  return new Weaverse({
    data: { id: rootId, rootId, items: [root, ...items] },
  } as any)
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
    let page = createPage('page', [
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
    createPage('other', [{ id: 'other-page-filters', type: 'filters' }])
    let page = createPage('page', [
      { id: 'current', type: 'toolbar' },
      { id: 'filters-1', type: 'filters' },
      { id: 'filters-2', type: 'filters' },
    ])

    let id = findId(page, { type: 'filters' })

    expect(id).toBe('filters-1')
  })

  it('should_follow_the_live_page_when_studio_adds_and_deletes_items', () => {
    let page = createPage('page', [
      { id: 'current', type: 'toolbar' },
      { id: 'deleted-filters', type: 'filters' },
    ])
    let root = Weaverse.itemInstances.get('page')
    // Studio registers a new item and edits its parent's children only.
    page.createItemInstance({ id: 'new-filters', type: 'filters' })
    root.setData({ children: [{ id: 'current' }, { id: 'new-filters' }] })

    let id = findId(page, { type: 'filters' })

    expect(id).toBe('new-filters')
  })

  it('should_not_return_the_current_item_when_the_type_is_empty', () => {
    let page = createPage('page', [{ id: 'current', type: 'toolbar' }])

    let id = findId(page, { type: '' })

    expect(id).toBeNull()
  })

  it('should_return_null_without_logging_when_the_page_lacks_the_type', () => {
    createPage('other', [{ id: 'other-page-filters', type: 'filters' }])
    let page = createPage('page', [{ id: 'current', type: 'toolbar' }])

    let id = findId(page, { type: 'filters' })

    expect({ id, logs: log.mock.calls.length }).toEqual({ id: null, logs: 0 })
  })

  it('should_log_and_return_null_when_an_id_is_unknown', () => {
    let page = createPage('page', [{ id: 'current', type: 'toolbar' }])

    let id = findId(page, 'missing')

    expect({ id, logs: log.mock.calls }).toEqual({
      id: null,
      logs: [['Item instance missing not found']],
    })
  })
})
