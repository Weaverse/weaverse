import path from 'node:path'
import chalk from 'chalk'
import spawn from 'cross-spawn'
import fs from 'fs-extra'
import ora from 'ora'

/**
 * The dependency install command for a template's package manager. An npm
 * project with a committed `package-lock.json` installs exactly that graph
 * with `npm ci`, which fails instead of re-resolving when the lockfile and
 * `package.json` disagree. Without a lockfile npm resolves the newest
 * matching versions.
 * @param {Object} template - Template configuration object
 * @param {Object} [options]
 * @param {boolean} [options.hasLockfile=false] - The project ships `package-lock.json`
 * @returns {{ command: string, args: string[] }}
 */
export let getInstallCommand = (template, { hasLockfile = false } = {}) => {
  if (template.packageManager === 'bun') {
    return { command: 'bun', args: ['install'] }
  }
  return {
    command: 'npm',
    args: [hasLockfile ? 'ci' : 'install', '--legacy-peer-deps'],
  }
}

/**
 * The command that starts a template's dev server, e.g. `bun run dev`.
 * @param {Object} template - Template configuration object
 * @returns {string}
 */
export let getDevCommand = (template) => `${template.packageManager} run dev`

/**
 * Whether a Hydrogen scaffold must be configured before its dev server starts.
 * @param {Object} template - Template configuration object
 * @param {{ ready: boolean, invalidKeys: string[] } | undefined} shopifyEnvironment
 * @returns {boolean}
 */
export let requiresShopifyConfiguration = (template, shopifyEnvironment) =>
  template.framework === 'hydrogen' && shopifyEnvironment?.ready === false

let formatKeyList = (keys) => {
  if (keys.length < 2) {
    return keys[0] ?? 'the required Shopify keys'
  }
  return `${keys.slice(0, -1).join(', ')} and ${keys.at(-1)}`
}

/**
 * The next-step lines printed after a project is created.
 * @param {string} projectName - The project folder name
 * @param {Object} template - Template configuration object; a licensed
 *   partner theme (`--pass`) carries `partnerTheme: { hasProjectId }`
 * @param {Object} [options]
 * @param {boolean} [options.installed=true] - Whether dependencies are installed
 * @returns {string[]} Lines to print, in order
 */
export let getNextSteps = (
  projectName,
  template,
  { installed = true, shopifyEnvironment } = {}
) => {
  let steps = [`cd ${projectName}`]
  if (!installed) {
    steps.push(`${template.packageManager} install`)
  }

  if (template.partnerTheme) {
    // A partner theme's .env.example may have no demo store, so connecting a
    // store comes before the first run, not "later".
    if (!template.partnerTheme.hasProjectId) {
      steps.push(
        'Set WEAVERSE_PROJECT_ID in .env to your Weaverse project ID (Weaverse dashboard → your project)'
      )
    }
    steps.push(
      'Connect your Shopify store (see below)',
      getDevCommand(template),
      `Open http://localhost:${template.devPort} and connect it in Weaverse Studio`
    )
    return [
      ...steps.map((step, index) => `${index + 1}. ${step}`),
      '',
      'To connect your Shopify store:',
      '- Store on a Shopify plan: install the Hydrogen sales channel (https://apps.shopify.com/hydrogen),',
      '  create a Hydrogen storefront, then run: npx shopify hydrogen env pull',
      '- Development store: install the Headless sales channel (https://apps.shopify.com/headless)',
      '  and copy the Storefront API values into .env',
    ]
  }

  if (template.framework === 'nextjs') {
    steps.push(
      'Add your Shopify Storefront API keys to .env: PUBLIC_STORE_DOMAIN, PRIVATE_STOREFRONT_API_TOKEN and PUBLIC_STOREFRONT_API_TOKEN',
      getDevCommand(template),
      `Open http://localhost:${template.devPort} and connect it in Weaverse Studio`
    )
    return [
      ...steps.map((step, index) => `${index + 1}. ${step}`),
      '',
      'This theme runs against a real Shopify store, so it needs the keys before it starts.',
      'Get them from the Headless sales channel (https://apps.shopify.com/headless).',
      'Guide: https://weaverse.io/docs/nextjs/quickstart',
    ]
  }

  if (requiresShopifyConfiguration(template, shopifyEnvironment)) {
    steps.push(
      `Configure Shopify in .env: ${formatKeyList(shopifyEnvironment.invalidKeys)}`,
      getDevCommand(template),
      `Open http://localhost:${template.devPort} in your browser`
    )
    return [
      ...steps.map((step, index) => `${index + 1}. ${step}`),
      '',
      'This theme requires a real Shopify store before it starts.',
      '- Store on a Shopify plan: install the Hydrogen sales channel (https://apps.shopify.com/hydrogen),',
      '  create a Hydrogen storefront, then run: npx shopify hydrogen env pull',
      '- Development store: install the Headless sales channel (https://apps.shopify.com/headless)',
      '  and copy the Storefront API values into .env',
    ]
  }

  steps.push(
    getDevCommand(template),
    `Open http://localhost:${template.devPort} in your browser`
  )
  return [
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    '',
    'The demo store works out of the box. To connect your own Shopify store later:',
    '- Store on a Shopify plan: install the Hydrogen sales channel (https://apps.shopify.com/hydrogen),',
    '  create a Hydrogen storefront, then run: npx shopify hydrogen env pull',
    '- Development store: install the Headless sales channel (https://apps.shopify.com/headless)',
    '  and copy the Storefront API values into .env',
  ]
}

/**
 * Prints the success banner and next steps.
 * @param {string} projectName - The project folder name
 * @param {Object} template - Template configuration object
 * @param {Object} [options]
 * @param {boolean} [options.installed=true] - Whether dependencies are installed
 * @returns {void}
 */
export let printNextSteps = (projectName, template, options) => {
  console.log(chalk.green('\n🎉 Project created successfully!'))
  console.log(chalk.blue('\nNext steps:'))
  for (let line of getNextSteps(projectName, template, options)) {
    console.log(chalk.gray(line))
  }
  console.log('')
}

/**
 * Installs dependencies for a newly created project and displays next steps.
 * The project's lockfile is kept, so npm installs the versions it locks; a
 * failed install stops with npm's own output and never retries another way.
 * @param {string} outputPath - The project directory path
 * @param {string} projectName - The project name for display purposes
 * @param {Object} template - Template configuration object
 * @returns {Promise<boolean>} True if installation succeeds
 * @throws {Error} If the install command fails
 */
export let installDependenciesAndRun = async (
  outputPath,
  projectName,
  template,
  options
) => {
  let hasLockfile = await fs.pathExists(
    path.join(outputPath, 'package-lock.json')
  )
  let { command, args } = getInstallCommand(template, { hasLockfile })
  let commandLine = [command, ...args].join(' ')

  if (command === 'npm' && !hasLockfile) {
    console.log(
      chalk.yellow(
        'This theme ships no package-lock.json, so npm resolves the newest matching versions. They may not have been tested together.'
      )
    )
  }

  let spinner = ora(`Installing dependencies (${commandLine})...`).start()
  // Kept only to show the user why an install failed.
  let output = []

  try {
    await new Promise((resolve, reject) => {
      let install = spawn(command, args, {
        cwd: outputPath,
        stdio: 'pipe',
      })
      install.stdout?.on('data', (chunk) => output.push(chunk))
      install.stderr?.on('data', (chunk) => output.push(chunk))

      install.on('close', (installCode) => {
        if (installCode === 0) {
          resolve()
        } else {
          reject(new Error(`${commandLine} exited with code ${installCode}`))
        }
      })

      install.on('error', (error) => {
        reject(error)
      })
    })
    spinner.succeed('Dependencies installed successfully')

    printNextSteps(projectName, template, options)

    return true
  } catch (error) {
    spinner.fail('Failed to install dependencies')
    let log = Buffer.concat(output).toString().trim()
    if (log) {
      console.error(log)
    }
    throw error
  }
}

/**
 * Starts the development server for a newly created project
 * @param {string} outputPath - The project directory path
 * @param {Object} template - Template configuration object
 * @returns {void} Starts the dev server process
 */
export let runDevServer = (outputPath, template) => {
  console.log(chalk.blue('Starting development server...\n'))

  let devCommand = getDevCommand(template)
  let runDev = spawn(template.packageManager, ['run', 'dev'], {
    cwd: outputPath,
    stdio: 'inherit',
  })

  runDev.on('close', (runDevCode) => {
    if (runDevCode !== 0) {
      console.error(chalk.red(`${devCommand} exited with code ${runDevCode}`))
    }
  })

  runDev.on('error', (error) => {
    console.error(
      chalk.red('Failed to start development server:'),
      error.message
    )
  })
}

/**
 * Displays manual setup instructions when automatic installation is skipped
 * @param {string} projectName - The project name for display in instructions
 * @param {Object} template - Template configuration object
 * @returns {void} Prints setup instructions to console
 */
export let showManualInstructions = (projectName, template, options) => {
  printNextSteps(projectName, template, { ...options, installed: false })
}
