import { randomBytes } from 'node:crypto'
import fs from 'fs-extra'
import ora from 'ora'

const REQUIRED_SHOPIFY_KEYS = [
  'PUBLIC_STORE_DOMAIN',
  'PUBLIC_STOREFRONT_API_TOKEN',
]
const SESSION_SECRET_BYTES = 32

export let generateSessionSecret = () =>
  randomBytes(SESSION_SECRET_BYTES).toString('hex')

let readEnvironmentValue = (envContent, key) => {
  let match = envContent.match(new RegExp(`^${key}[ \\t]*=[ \\t]*(.*)$`, 'm'))
  let value = match?.[1]?.trim() ?? ''
  let [quote] = value
  if ((quote === '"' || quote === "'") && value.at(-1) === quote) {
    return value.slice(1, -1).trim()
  }
  return value
}

let isPlaceholder = (value) =>
  !value || /<[^>]+>/.test(value) || /^(?:your|replace|change)[-_]/i.test(value)

let isValidShopifyDomain = (value) => {
  if (isPlaceholder(value)) {
    return false
  }
  try {
    let url = new URL(`https://${value}`)
    return (
      url.hostname === value &&
      url.pathname === '/' &&
      value.endsWith('.myshopify.com')
    )
  } catch {
    return false
  }
}

/**
 * Checks only the public Shopify values required to render a generated theme.
 * Values are never returned, so callers can report invalid key names without
 * leaking tokens.
 * @param {string} envContent - Generated environment file contents
 * @returns {{ ready: boolean, invalidKeys: string[] }} Shopify readiness
 */
export let inspectShopifyEnvironment = (envContent) => {
  let values = Object.fromEntries(
    REQUIRED_SHOPIFY_KEYS.map((key) => [
      key,
      readEnvironmentValue(envContent, key),
    ])
  )
  let invalidKeys = REQUIRED_SHOPIFY_KEYS.filter((key) => {
    let value = values[key]
    return key === 'PUBLIC_STORE_DOMAIN'
      ? !isValidShopifyDomain(value)
      : isPlaceholder(value)
  })
  return { ready: invalidKeys.length === 0, invalidKeys }
}

/**
 * Creates .env file from .env.example template with project-specific values
 * @param {string} path - The project directory path
 * @param {string | null} projectId - The project ID to inject into environment
 *   variables; without one, `WEAVERSE_PROJECT_ID` is left as `.env.example` has it
 * @param {Object} [options]
 * @param {boolean} [options.sessionSecret=true] - Generate `SESSION_SECRET`
 *   (Hydrogen templates need it; Forward has no such key)
 * @returns {Promise<{ ready: boolean, invalidKeys: string[] }>} Shopify
 *   readiness after the .env file is created
 * @throws {Error} If file operations fail
 */
export let createEnvFile = async (
  path,
  projectId,
  { sessionSecret: withSessionSecret = true } = {}
) => {
  let spinner = ora('Setting up environment variables...').start()
  try {
    // Partner theme sources may ship without an .env.example: start empty.
    let envExamplePath = `${path}/.env.example`
    let envContent = (await fs.pathExists(envExamplePath))
      ? await fs.readFile(envExamplePath, 'utf-8')
      : ''

    // Replace existing WEAVERSE_PROJECT_ID or add it if it doesn't exist
    if (projectId && envContent.includes('WEAVERSE_PROJECT_ID=')) {
      envContent = envContent.replace(
        /WEAVERSE_PROJECT_ID=.*/,
        `WEAVERSE_PROJECT_ID=${projectId}`
      )
    } else if (projectId) {
      envContent = `${envContent}\nWEAVERSE_PROJECT_ID=${projectId}`
    }

    // Hydrogen requires SESSION_SECRET; generate a real one so the template's
    // placeholder (e.g. "foobar") never ships and users are never asked for it.
    if (withSessionSecret) {
      let sessionSecret = generateSessionSecret()
      if (envContent.includes('SESSION_SECRET=')) {
        envContent = envContent.replace(
          /^SESSION_SECRET=.*/m,
          `SESSION_SECRET="${sessionSecret}"`
        )
      } else {
        envContent = `${envContent}\nSESSION_SECRET="${sessionSecret}"`
      }
    }

    let shopifyEnvironment = inspectShopifyEnvironment(envContent)
    await fs.writeFile(`${path}/.env`, envContent)
    spinner.succeed('Environment variables configured')
    return shopifyEnvironment
  } catch (error) {
    spinner.fail('Failed to set up environment variables')
    throw error
  }
}

/**
 * Converts a string to kebab-case format (lowercase with hyphens)
 * @param {string} str - The string to convert
 * @returns {string} The kebab-case formatted string
 */
export let toKebabCase = (str) =>
  str
    .replace(/([a-z0-9]|(?=[A-Z]))([A-Z])/g, '$1-$2')
    .replace(/[\s_]+/g, '-')
    .toLowerCase()
