import type { Weaverse, WeaverseItemStore } from '@weaverse/react'

/**
 * Lifecycle invariant: every item store rendered by a runtime must point back
 * at that same runtime (`item.weaverse === runtime`).
 *
 * In the browser, core shares item stores between runtimes and keys them by
 * item id only. A client navigation that creates a runtime for a new URL (e.g.
 * `/` → `/fr-fr`, or another product variant) reuses the existing stores and
 * merely calls `setData()` on them. Their `weaverse` back-reference keeps
 * pointing at the previous runtime, and everything read through it goes stale:
 * item snapshots overlay `this.weaverse.translationMap`, so translation edits
 * made in Studio would no longer show.
 *
 * Rebind only the items of the runtime's page, plus any item it translates:
 * sections added in Studio are missing from the page until they are published.
 * Other pages on the same document keep their own items. This notifies no
 * subscriber, so it is safe during render.
 */
export function rebindPageItems(
  runtime: Weaverse & { translationMap: Record<string, unknown> }
) {
  // Typed as always present, but a payload without a page leaves it unset.
  let data = runtime.data as Weaverse['data'] | undefined
  let pageIds = (data?.items ?? []).map(({ id }) => id)
  for (let id of [...pageIds, ...Object.keys(runtime.translationMap)]) {
    let instance: WeaverseItemStore | undefined = runtime.itemInstances.get(id)
    if (instance) {
      instance.weaverse = runtime
    }
  }
}
