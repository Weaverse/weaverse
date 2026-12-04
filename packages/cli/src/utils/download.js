import chalk from 'chalk'
import decompress from 'decompress'
import fs from 'fs-extra'
import nodeFetch from 'node-fetch'
import ora from 'ora'
import { getDownloadFolder, getDownloadURL } from '../constants/templates.js'
import {
  downloadThemeSource,
  extractThemeSource,
  requestThemeSource,
} from './theme-source.js'

/**
 * Template folders that only serve the Weaverse team: .weaverse holds internal
 * specs and docs, .github holds workflows (Oxygen deploy, CI, code review)
 * that depend on Weaverse secrets and would fail in a new project.
 */
const TEMPLATE_INTERNAL_FOLDERS = ['.weaverse', '.github']

/** How long the Weaverse release lookup may take before GitHub is used. */
const LOOKUP_TIMEOUT_MS = 15_000
const FIRST_SERVER_ERROR = 500

/**
 * Removes Weaverse-internal folders from the output path if they exist
 * @param {string} outputPath - The project output directory
 * @returns {Promise<boolean>} True if all folders were removed or didn't exist, false on error
 */
export async function removeTemplateInternalFolders(outputPath) {
  let ok = true
  for (let folder of TEMPLATE_INTERNAL_FOLDERS) {
    try {
      await fs.remove(`${outputPath}/${folder}`)
    } catch (error) {
      console.warn(
        chalk.yellow(
          `Warning: Could not remove ${folder} folder: ${error.message}`
        )
      )
      ok = false
    }
  }
  return ok
}

/**
 * The way out when a Weaverse template's release can't be installed.
 * @param {Object} template - Template configuration object
 * @returns {string}
 */
let commitHint = (template) =>
  `To install from GitHub instead, pass --commit=<sha> (see ${template.repoURL}/commits/main).`

/**
 * Messages for a Weaverse template looked up on Weaverse by name. There is no
 * `not_found`: it means the template is not published yet, and its GitHub
 * source is used instead.
 * @param {Object} template - Template configuration object
 * @returns {Record<string, string>}
 */
let templateLookupErrors = (template) => ({
  not_free: `Weaverse lists "${template.name}" as a paid theme, so it cannot be installed with --template. ${commitHint(template)}`,
  rate_limited: `Too many install attempts. Wait a minute, then try again. ${commitHint(template)}`,
})

/**
 * Why the template's GitHub source stands in for its Weaverse release, or null
 * when the lookup failure must stop the run (a paid listing, rate limiting, an
 * unexpected answer): those would otherwise install a different source than
 * the dashboard without the user asking for it.
 * @param {Object} template - Template configuration object
 * @param {import('./theme-source.js').ThemeSourceError} error
 * @returns {string | null}
 */
let githubFallbackReason = (template, error) => {
  if (error.code === 'not_found') {
    return `${template.name} is not published on Weaverse yet`
  }
  if (error.code === 'unreachable') {
    return 'Weaverse could not be reached'
  }
  if (error.status >= FIRST_SERVER_ERROR) {
    return `Weaverse answered HTTP ${error.status}`
  }
  return null
}

/**
 * Downloads and extracts a template from its GitHub repository
 * @param {Object} template - Template configuration object
 * @param {string} outputPath - Destination directory for extracted files
 * @param {string} [commitHash] - Specific commit hash to download (optional)
 * @param {Object} [options]
 * @param {typeof nodeFetch} [options.fetch] - HTTP client (tests)
 * @param {string} [options.note] - Why GitHub is the source, shown after it
 * @param {boolean} [options.emptyFirst] - Empty `outputPath` once the
 *   download succeeded (a confirmed overwrite)
 * @returns {Promise<boolean>} Resolves true when download and extraction complete
 * @throws {Error} If download or extraction fails
 */
export async function downloadAndExtractTemplate(
  template,
  outputPath,
  commitHash,
  { fetch = nodeFetch, note, emptyFirst = false } = {}
) {
  let downloadURL = getDownloadURL(template, commitHash)
  let downloadFolder = getDownloadFolder(template, commitHash)

  console.log(
    chalk.gray(`- Source: ${downloadURL}${note ? ` (${note})` : ''}\n`)
  )

  let spinner = ora('Downloading template...').start()

  try {
    let response = await fetch(downloadURL)

    if (!response.ok) {
      spinner.fail('Failed to download template')
      throw new Error(
        `Failed to download template: ${response.statusText}. Make sure the commit hash is valid.`
      )
    }

    let arrayBuffer = await response.arrayBuffer()
    let buffer = Buffer.from(arrayBuffer)

    spinner.text = 'Extracting template...'
    if (emptyFirst) {
      await fs.emptyDir(outputPath)
    }
    await decompress(buffer, `${outputPath}/temp`)

    spinner.text = 'Setting up project files...'
    // Move contents from temp to the root of outputPath and then remove temp
    let files = await fs.readdir(`${outputPath}/temp/${downloadFolder}`)
    for (let file of files) {
      await fs.move(
        `${outputPath}/temp/${downloadFolder}/${file}`,
        `${outputPath}/${file}`
      )
    }
    await fs.remove(`${outputPath}/temp`)

    await removeTemplateInternalFolders(outputPath)

    spinner.succeed('Template downloaded and extracted successfully')
    return true
  } catch (error) {
    spinner.fail('Failed to process template')
    throw error
  }
}

/**
 * Installs a Weaverse template's source into `outputPath`.
 *
 * Without a commit, the release published on Weaverse comes first (the source
 * the dashboard installs), fetched by the template name as a free theme handle
 * and checked against its SHA-256. When Weaverse has not published the
 * template yet (`not_found`), can't be reached or fails (5xx), the GitHub main
 * branch is used instead. With a commit, GitHub is used directly. One gray
 * `Source:` line says which source was used.
 *
 * @param {Object} template - Template configuration object
 * @param {string} outputPath - Destination directory
 * @param {Object} options
 * @param {string} [options.commit] - GitHub commit to install
 * @param {string} options.apiBase - Builder origin
 * @param {boolean} [options.emptyFirst] - Empty `outputPath` once a source
 *   is downloaded (a confirmed overwrite), so a failed run leaves it as it was
 * @param {typeof nodeFetch} [options.fetch] - HTTP client (tests)
 * @param {number} [options.timeoutMs] - Lookup timeout (tests)
 * @returns {Promise<boolean>} Resolves true when the source is in place
 * @throws {Error} With a user-facing message on any failure
 */
export async function installTemplateSource(
  template,
  outputPath,
  {
    commit,
    apiBase,
    emptyFirst = false,
    fetch = nodeFetch,
    timeoutMs = LOOKUP_TIMEOUT_MS,
  }
) {
  console.log(chalk.blue('\n🚀 Starting project creation...\n'))
  console.log(chalk.gray('Template details:'))
  console.log(chalk.gray(`- Name: ${template.name}`))
  console.log(chalk.gray(`- Description: ${template.description}`))

  if (commit) {
    return downloadAndExtractTemplate(template, outputPath, commit, {
      fetch,
      emptyFirst,
    })
  }

  let spinner = ora(
    `Looking up the published ${template.name} release on Weaverse...`
  ).start()
  let source
  try {
    source = await requestThemeSource({
      apiBase,
      credential: { handle: template.name },
      errors: templateLookupErrors(template),
      fetch,
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    let reason = githubFallbackReason(template, error)
    if (!reason) {
      spinner.fail(`Could not get ${template.name} from Weaverse`)
      throw error
    }
    spinner.stop()
    return downloadAndExtractTemplate(template, outputPath, undefined, {
      fetch,
      note: reason,
      emptyFirst,
    })
  }
  spinner.stop()
  console.log(
    chalk.gray(
      `- Source: Weaverse release ${source.fileName} (revision ${source.revisionId})\n`
    )
  )

  spinner = ora('Downloading template...').start()
  try {
    let zip = await downloadThemeSource({
      url: source.url,
      sha256: source.sha256,
      fetch,
      nextStep: 'Try again.',
    })
    spinner.text = 'Extracting template...'
    if (emptyFirst) {
      await fs.emptyDir(outputPath)
    }
    await extractThemeSource(zip, outputPath)
    await removeTemplateInternalFolders(outputPath)
    spinner.succeed('Template downloaded, verified and extracted')
    return true
  } catch (error) {
    spinner.fail('Failed to process template')
    throw new Error(`${error.message} ${commitHint(template)}`, {
      cause: error,
    })
  }
}
