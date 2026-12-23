import type { Weaverse, WeaverseItemStore } from '@weaverse/react'

/**
 * Lifecycle invariant: every item store rendered by a runtime must point back
 * at that same runtime (`item.weaverse === runtime`).
 *
 * Core keeps `Weaverse.itemInstances` process-wide and keyed by item id only,
 * so a client navigation that recreates the runtime for a new URL (e.g. `/` →
 * `/fr-fr`, or another product variant) reuses the existing stores and merely
 * calls `setData()` on them. Their `weaverse` back-reference keeps pointing at
 * the previous runtime, and everything read through it goes stale: item
 * snapshots overlay `this.weaverse.translationMap`, so translation edits made
 * in Studio would no longer show.
 *
 * Rebind only the items belonging to the freshly rendered page. Other runtimes
 * on the same document own their own item ids and must keep their bindings.
 * This notifies no subscriber, so it is safe during render.
 */
export function rebindPageItems(runtime: Weaverse) {
  // Typed as always present, but a payload without a page leaves it unset.
  let data = runtime.data as Weaverse['data'] | undefined
  for (let { id } of data?.items ?? []) {
    let instance: WeaverseItemStore | undefined = runtime.itemInstances.get(id)
    if (instance) {
      instance.weaverse = runtime
    }
  }
}
