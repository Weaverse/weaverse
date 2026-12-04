import path from 'node:path'
import chalk from 'chalk'
import decompress from 'decompress'
import fs from 'fs-extra'
import fetch from 'node-fetch'
import ora from 'ora'
import { getDownloadFolder, getDownloadURL } from '../constants/templates.js'
import { planTemplateFiles } from './template-files.js'

/**
 * Template folders that only serve the Weaverse team: .weaverse holds internal
 * specs and docs, .github holds workflows (Oxygen deploy, CI, code review)
 * that depend on Weaverse secrets and would fail in a new project.
 */
const TEMPLATE_INTERNAL_FOLDERS = ['.weaverse', '.github']

// Probe the nearest existing destination directory, which may be on a different
// volume from os.tmpdir(). All probe writes stay in a fresh private directory.
async function isCaseSensitiveDestination(outputPath) {
  let directory = path.resolve(outputPath)
  for (;;) {
    try {
      await fs.stat(directory)
      break
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error
      }
      let parent = path.dirname(directory)
      if (parent === directory) {
        throw error
      }
      directory = parent
    }
  }
  let probe = await fs.mkdtemp(path.join(directory, '.weaverse-case-'))
  try {
    await fs.writeFile(path.join(probe, 'case-probe'), '')
    try {
      await fs.stat(path.join(probe, 'CASE-PROBE'))
      return false
    } catch (error) {
      if (error.code === 'ENOENT') {
        return true
      }
      throw error
    }
  } finally {
    await fs.remove(probe)
  }
}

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
 * Downloads and extracts a template from GitHub repository
 * @param {Object} template - Template configuration object
 * @param {string} outputPath - Destination directory for extracted files
 * @param {string} [commitHash] - Specific commit hash to download (optional)
 * @param {{ platform?: string }} [options] - Host platform override for portable tests
 * @returns {Promise<boolean>} True when download and extraction complete
 * @throws {Error} If download or extraction fails
 */
export async function downloadAndExtractTemplate(
  template,
  outputPath,
  commitHash,
  { platform = process.platform } = {}
) {
  let downloadURL = getDownloadURL(template, commitHash)
  let downloadFolder = getDownloadFolder(template, commitHash)

  console.log(chalk.blue('\n🚀 Starting project creation...\n'))
  console.log(chalk.gray('Template details:'))
  console.log(chalk.gray(`- Name: ${template.name}`))
  console.log(chalk.gray(`- Description: ${template.description}`))
  console.log(chalk.gray(`- Source: ${downloadURL}\n`))

  let spinner = ora('Downloading template...').start()

  let stagingPath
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
    let entries = await decompress(buffer)
    let caseSensitive =
      platform !== 'win32' && (await isCaseSensitiveDestination(outputPath))
    let files = planTemplateFiles(entries, downloadFolder, platform, {
      caseSensitive,
    })
    await fs.ensureDir(outputPath)
    stagingPath = await fs.mkdtemp(path.join(outputPath, '.weaverse-template-'))
    // Never extract through existing links, and write all regular targets first.
    for (let file of files.filter((entry) => entry.type !== 'symlink')) {
      let target = path.join(stagingPath, file.path)
      if (file.type === 'directory') {
        await fs.ensureDir(target)
      } else {
        await fs.outputFile(target, file.data, { mode: file.mode })
      }
    }
    for (let file of files.filter((entry) => entry.type === 'symlink')) {
      let target = path.join(stagingPath, file.path)
      await fs.ensureDir(path.dirname(target))
      await fs.symlink(file.linkname, target)
    }

    spinner.text = 'Setting up project files...'
    // Move the template contents out of this invocation's private staging folder.
    let topLevelFiles = await fs.readdir(`${stagingPath}/${downloadFolder}`)
    for (let file of topLevelFiles) {
      await fs.move(
        `${stagingPath}/${downloadFolder}/${file}`,
        `${outputPath}/${file}`
      )
    }

    await removeTemplateInternalFolders(outputPath)

    spinner.succeed('Template downloaded and extracted successfully')
    return true
  } catch (error) {
    spinner.fail('Failed to process template')
    throw error
  } finally {
    if (stagingPath) {
      await fs.remove(stagingPath)
    }
  }
}
