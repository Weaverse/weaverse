import { beforeEach, describe, expect, it, vi } from 'vitest'
import { finishProject } from '../src/utils/project-setup.js'

const installMocks = vi.hoisted(() => ({
  getDevCommand: vi.fn(() => 'npm run dev'),
  installDependenciesAndRun: vi.fn(),
  requiresShopifyConfiguration: vi.fn(
    (_template, shopifyEnvironment) => shopifyEnvironment?.ready === false
  ),
  runDevServer: vi.fn(),
  showManualInstructions: vi.fn(),
}))

vi.mock('../src/utils/install.js', () => installMocks)

describe('finishProject', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('should_not_start_dev_when_shopify_environment_contains_placeholders', async () => {
    // Arrange
    let template = {
      name: 'maison',
      framework: 'hydrogen',
      packageManager: 'npm',
      devPort: 3456,
    }

    // Act
    await finishProject({
      outputPath: '/tmp/test-store',
      projectName: 'test-store',
      template,
      skipInstall: false,
      nonInteractive: true,
      dev: true,
      shopifyEnvironment: {
        ready: false,
        invalidKeys: ['PUBLIC_STORE_DOMAIN', 'PUBLIC_STOREFRONT_API_TOKEN'],
      },
    })

    // Assert
    expect(installMocks.runDevServer).not.toHaveBeenCalled()
  })
})
