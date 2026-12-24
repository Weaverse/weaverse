import { Weaverse } from '@weaverse/react'
import { forgetDefinitions } from '../utils/forget-definitions'
import { isDevelopment } from '../utils/is-development'
import { ensureNextItemConstructor } from './item'
import { defaultMainComponent } from './main'
import type { WeaverseNextComponent } from './types'

const MAIN_TYPE = 'main'

export function registerWeaverseNextComponents(
  components: WeaverseNextComponent[]
) {
  ensureNextItemConstructor()

  if (isDevelopment()) {
    forgetDefinitions(components)
  }

  let hasUserMain = components.some(
    (component) => component.schema?.type === MAIN_TYPE
  )
  let effectiveComponents = hasUserMain
    ? components
    : [defaultMainComponent, ...components]

  for (let component of effectiveComponents) {
    let type = component.schema.type
    let element = {
      type,
      Component: component.default,
      schema: component.schema,
      loader: component.loader,
    }

    if (type === MAIN_TYPE && hasUserMain) {
      Weaverse.elementRegistry.set(type, element)
      continue
    }

    if (type) {
      Weaverse.registerElement(element)
    }
  }
}
