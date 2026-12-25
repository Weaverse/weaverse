import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { isDevelopment } from '../src/utils/is-development'

function runInlinedWithoutProcess(environment: string) {
  let source = isDevelopment
    .toString()
    .replaceAll('process.env.NODE_ENV', JSON.stringify(environment))
  return runInNewContext(`(${source})()`)
}

function runWithProcess(env: Record<string, string>) {
  return runInNewContext(`(${isDevelopment})()`, { process: { env } })
}

describe('isDevelopment', () => {
  it('should_be_true_when_a_dev_server_inlines_the_signal_without_a_process', () => {
    expect(runInlinedWithoutProcess('development')).toBe(true)
  })

  it('should_be_false_when_a_production_build_inlines_the_signal', () => {
    expect(runInlinedWithoutProcess('production')).toBe(false)
  })

  it('should_be_true_when_node_runs_the_package_in_development', () => {
    expect(runWithProcess({ NODE_ENV: 'development' })).toBe(true)
  })

  it('should_be_false_when_node_has_no_signal', () => {
    expect(runWithProcess({})).toBe(false)
  })

  it('should_be_false_without_throwing_when_process_does_not_exist', () => {
    expect(runInNewContext(`(${isDevelopment})()`)).toBe(false)
  })
})
