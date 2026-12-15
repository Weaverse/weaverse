import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'fs-extra'
import { describe, expect, it } from 'vitest'
import { TEMPLATES } from '../src/constants/templates.js'
import {
  createEnvFile,
  inspectShopifyEnvironment,
} from '../src/utils/environment.js'
import { getNextSteps } from '../src/utils/install.js'

const REQUIRED_SHOPIFY_KEYS = [
  'PUBLIC_STORE_DOMAIN',
  'PUBLIC_STOREFRONT_API_TOKEN',
]
const REQUIRED_CONFIGURATION_STEP =
  '2. Configure Shopify in .env: PUBLIC_STORE_DOMAIN and PUBLIC_STOREFRONT_API_TOKEN'

describe('Hydrogen template onboarding contract', () => {
  it('should_report_empty_token_when_followed_by_another_environment_key', () => {
    // Arrange
    let envContent = [
      'PUBLIC_STORE_DOMAIN=shop.myshopify.com',
      'PUBLIC_STOREFRONT_API_TOKEN=',
      'WEAVERSE_PROJECT_ID=demo-project',
    ].join('\n')

    // Act
    let result = inspectShopifyEnvironment(envContent)

    // Assert
    expect(result).toEqual({
      ready: false,
      invalidKeys: ['PUBLIC_STOREFRONT_API_TOKEN'],
    })
  })

  it.each(['maison', 'naturelle', 'aspen'])(
    'should_require_shopify_configuration_when_%s_generates_placeholder_environment',
    async (templateName) => {
      // Arrange
      let testDir = await fs.mkdtemp(
        path.join(tmpdir(), `weaverse-cli-${templateName}-`)
      )
      let template = TEMPLATES.find(({ name }) => name === templateName)
      await fs.writeFile(
        path.join(testDir, '.env.example'),
        [
          'SESSION_SECRET="<random-64-character-hex-string>"',
          'PUBLIC_STORE_DOMAIN="<store>.myshopify.com"',
          'PUBLIC_STOREFRONT_API_TOKEN="<public-storefront-token>"',
          'WEAVERSE_PROJECT_ID="<weaverse-project-id>"',
        ].join('\n')
      )

      // Act
      let shopifyEnvironment = await createEnvFile(testDir, 'test-project')
      let envContent = await fs.readFile(path.join(testDir, '.env'), 'utf8')
      let nextSteps = getNextSteps('test-store', template, {
        shopifyEnvironment,
      })
      await fs.remove(testDir)

      // Assert
      expect({
        generatedEnvironmentKeepsSafePlaceholders:
          envContent.includes('PUBLIC_STORE_DOMAIN="<store>.myshopify.com"') &&
          envContent.includes(
            'PUBLIC_STOREFRONT_API_TOKEN="<public-storefront-token>"'
          ),
        shopifyEnvironment,
        configurationStep: nextSteps[1],
        developmentStep: nextSteps[2],
        promisesWorkingDemo: nextSteps.some((step) =>
          step.includes('demo store works out of the box')
        ),
        printsPlaceholderToken: nextSteps.some((step) =>
          step.includes('<public-storefront-token>')
        ),
      }).toEqual({
        generatedEnvironmentKeepsSafePlaceholders: true,
        shopifyEnvironment: {
          ready: false,
          invalidKeys: REQUIRED_SHOPIFY_KEYS,
        },
        configurationStep: REQUIRED_CONFIGURATION_STEP,
        developmentStep: '3. npm run dev',
        promisesWorkingDemo: false,
        printsPlaceholderToken: false,
      })
    }
  )

  it('should_keep_demo_promise_when_pilot_generates_valid_demo_environment', async () => {
    // Arrange
    let testDir = await fs.mkdtemp(path.join(tmpdir(), 'weaverse-cli-pilot-'))
    let template = TEMPLATES.find(({ name }) => name === 'pilot')
    await fs.writeFile(
      path.join(testDir, '.env.example'),
      [
        'SESSION_SECRET="demo-secret"',
        'PUBLIC_STORE_DOMAIN="weaverse-hydrogen.myshopify.com"',
        'PUBLIC_STOREFRONT_API_TOKEN="safe-public-demo-token"',
        'WEAVERSE_PROJECT_ID="demo-project"',
      ].join('\n')
    )

    // Act
    let shopifyEnvironment = await createEnvFile(testDir, 'test-project')
    let nextSteps = getNextSteps('test-store', template, {
      shopifyEnvironment,
    })
    await fs.remove(testDir)

    // Assert
    expect({
      shopifyEnvironment,
      promisesWorkingDemo: nextSteps.some((step) =>
        step.includes('demo store works out of the box')
      ),
      requiresConfiguration: nextSteps.some((step) =>
        step.includes('Configure Shopify in .env')
      ),
    }).toEqual({
      shopifyEnvironment: { ready: true, invalidKeys: [] },
      promisesWorkingDemo: true,
      requiresConfiguration: false,
    })
  })
})
