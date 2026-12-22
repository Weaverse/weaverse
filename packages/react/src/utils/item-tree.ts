import type { Weaverse, WeaverseItemStore } from '@weaverse/core'

/**
 * Determines the root element ID for the Weaverse component tree.
 * Falls back through multiple strategies to ensure a valid root is always found:
 * 1. Use explicit rootId from context.data if available
 * 2. Find the first element with type 'main' in items array
 * 3. Use projectId as final fallback
 */
export const getRootId = (context: Weaverse): string => {
  // Strategy 1: Explicit rootId
  if (context.data.rootId) {
    return context.data.rootId
  }

  // Strategy 2: Find main element
  let mainItem = context.data?.items?.find((item) => item.type === 'main')
  if (mainItem?.id) {
    return mainItem.id
  }

  // Strategy 3: Fallback to projectId
  return context.projectId
}

/**
 * The first item of `type` in the page's tree, in display order.
 *
 * Follows `children` from the root, as the renderer does. The other two places
 * to look are wrong: `itemInstances` holds the items of every page, and Studio
 * doesn't update `data.items` when a section is added or deleted.
 */
export function findItemByType(
  context: Weaverse,
  type: string
): WeaverseItemStore | null {
  if (!context.data) {
    return null
  }
  const seen = new Set<string>()

  function visit(itemId: string): WeaverseItemStore | null {
    const item: WeaverseItemStore | undefined =
      context.itemInstances.get(itemId)
    if (!item || seen.has(itemId)) {
      return null
    }
    seen.add(itemId)
    if (item.data.type === type) {
      return item
    }
    const { children, childIds } = item.data
    const ids: string[] = children?.length
      ? children.map((child: { id: string }) => child.id)
      : (childIds ?? [])
    for (const id of ids) {
      const found = visit(id)
      if (found) {
        return found
      }
    }
    return null
  }

  return visit(getRootId(context))
}
