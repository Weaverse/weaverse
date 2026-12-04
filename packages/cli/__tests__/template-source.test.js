/* oxlint-disable no-magic-numbers -- HTTP statuses in fixtures */
import { createHash } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'fs-extra'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEMPLATES } from '../src/constants/templates.js'
import { installTemplateSource } from '../src/utils/download.js'
import { buildZip } from './helpers/zip.js'

const API_BASE = 'https://builder.test'
const LOOKUP_URL = `${API_BASE}/api/public/theme-source`
const RELEASE_URL = 'https://r2.test/pilot.zip?signature=abc'
const GITHUB_MAIN_URL =
  'https://github.com/Weaverse/pilot/archive/refs/heads/main.zip'
const SHA = 'abc1234'
const GITHUB_COMMIT_URL = `https://github.com/Weaverse/pilot/archive/${SHA}.zip`
const NOT_FREE_ERROR = /lists "pilot" as a paid theme.*--commit=<sha>/
const RATE_LIMITED_ERROR = /Too many install attempts.*--commit=<sha>/
const INTEGRITY_WITH_COMMIT_HINT =
  /integrity check.*Try again\. .*--commit=<sha>/

let pilot = TEMPLATES.find((t) => t.name === 'pilot')

let sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

let jsonResponse = (status, body) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

let releaseZip = buildZip([
  { name: 'pilot/package.json', data: '{"name":"pilot","from":"weaverse"}' },
  { name: 'pilot/.github/workflows/ci.yml', data: 'on: [push]' },
])

let githubZip = (folder) =>
  buildZip([
    {
      name: `${folder}/package.json`,
      data: '{"name":"pilot","from":"github"}',
    },
  ])

/**
 * A fetch that answers the Weaverse lookup with `lookup`, the release URL
 * with the release zip and GitHub archive URLs with a GitHub zip.
 * @param {(init: RequestInit) => Response | Promise<Response>} lookup
 */
let routedFetch = (lookup) =>
  vi.fn(async (url, init) => {
    if (url === LOOKUP_URL) {
      return lookup(init)
    }
    if (url === RELEASE_URL) {
      return new Response(releaseZip)
    }
    if (url === GITHUB_MAIN_URL) {
      return new Response(githubZip('pilot-main'))
    }
    if (url === GITHUB_COMMIT_URL) {
      return new Response(githubZip(`pilot-${SHA}`))
    }
    throw new Error(`unexpected fetch ${url}`)
  })

let releaseBody = () => ({
  url: RELEASE_URL,
  handle: 'pilot',
  fileName: 'pilot-2.1.0.zip',
  sha256: sha256(releaseZip),
  revisionId: 'rev_42',
})

describe('installTemplateSource', () => {
  let workDir
  let outputPath
  let logs

  beforeEach(async () => {
    workDir = await mkdtemp(path.join(tmpdir(), 'weaverse-cli-template-'))
    outputPath = path.join(workDir, 'shop')
    logs = []
    vi.spyOn(console, 'log').mockImplementation((line) => logs.push(line))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.remove(workDir)
  })

  let installedFrom = async () =>
    (await fs.readJson(path.join(outputPath, 'package.json'))).from

  it('should_install_the_published_weaverse_release_when_the_template_is_published', async () => {
    // Arrange
    let fetch = routedFetch(async () => jsonResponse(200, releaseBody()))

    // Act
    await installTemplateSource(pilot, outputPath, {
      apiBase: API_BASE,
      fetch,
    })

    // Assert
    expect({
      lookupBody: fetch.mock.calls[0][1].body,
      from: await installedFrom(),
      githubFolderKept: await fs.pathExists(path.join(outputPath, '.github')),
      sourceLine: logs.some((line) => String(line).includes('revision rev_42')),
      githubCalled: fetch.mock.calls.some(([url]) => url === GITHUB_MAIN_URL),
    }).toEqual({
      lookupBody: JSON.stringify({ handle: 'pilot' }),
      from: 'weaverse',
      githubFolderKept: false,
      sourceLine: true,
      githubCalled: false,
    })
  })

  it.each([
    [
      'not_found',
      async () => jsonResponse(404, { error: 'not_found' }),
      'pilot is not published on Weaverse yet',
    ],
    [
      'a network error',
      () => Promise.reject(new Error('ECONNREFUSED')),
      'Weaverse could not be reached',
    ],
    [
      'a server error',
      async () => new Response('Bad gateway', { status: 502 }),
      'Weaverse answered HTTP 502',
    ],
  ])(
    'should_fall_back_to_the_github_main_branch_on_%s',
    async (_case, lookup, reason) => {
      // Arrange
      let fetch = routedFetch(lookup)

      // Act
      await installTemplateSource(pilot, outputPath, {
        apiBase: API_BASE,
        fetch,
      })

      // Assert
      expect({
        from: await installedFrom(),
        sourceLine: logs.some((line) =>
          String(line).includes(`${GITHUB_MAIN_URL} (${reason})`)
        ),
      }).toEqual({ from: 'github', sourceLine: true })
    }
  )

  it('should_download_the_github_commit_without_asking_weaverse_when_a_commit_is_given', async () => {
    // Arrange
    let fetch = routedFetch(async () => jsonResponse(200, releaseBody()))

    // Act
    await installTemplateSource(pilot, outputPath, {
      commit: SHA,
      apiBase: API_BASE,
      fetch,
    })

    // Assert
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([GITHUB_COMMIT_URL])
  })

  it('should_fall_back_to_github_when_the_weaverse_lookup_times_out', async () => {
    // Arrange
    let fetch = routedFetch(
      (init) =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () =>
            reject(init.signal.reason)
          )
        })
    )

    // Act
    await installTemplateSource(pilot, outputPath, {
      apiBase: API_BASE,
      fetch,
      timeoutMs: 20,
    })

    // Assert
    expect(await installedFrom()).toBe('github')
  })

  it.each([
    [403, 'not_free', NOT_FREE_ERROR],
    [429, 'rate_limited', RATE_LIMITED_ERROR],
  ])(
    'should_stop_without_github_and_keep_the_folder_when_weaverse_answers_%i_%s',
    async (status, code, message) => {
      // Arrange
      await fs.outputFile(path.join(outputPath, 'keep.txt'), 'mine')
      let fetch = routedFetch(async () => jsonResponse(status, { error: code }))

      // Act
      let install = installTemplateSource(pilot, outputPath, {
        apiBase: API_BASE,
        emptyFirst: true,
        fetch,
      })

      // Assert
      await expect(install).rejects.toThrow(message)
      expect({
        urls: fetch.mock.calls.map(([url]) => url),
        kept: await fs.pathExists(path.join(outputPath, 'keep.txt')),
      }).toEqual({ urls: [LOOKUP_URL], kept: true })
    }
  )

  it('should_keep_the_folder_and_skip_github_when_the_release_fails_its_checksum', async () => {
    // Arrange
    await fs.outputFile(path.join(outputPath, 'keep.txt'), 'mine')
    let fetch = routedFetch(async () =>
      jsonResponse(200, { ...releaseBody(), sha256: 'c'.repeat(64) })
    )

    // Act
    let install = installTemplateSource(pilot, outputPath, {
      apiBase: API_BASE,
      emptyFirst: true,
      fetch,
    })

    // Assert
    await expect(install).rejects.toThrow(INTEGRITY_WITH_COMMIT_HINT)
    expect({
      githubCalled: fetch.mock.calls.some(([url]) => url === GITHUB_MAIN_URL),
      kept: await fs.pathExists(path.join(outputPath, 'keep.txt')),
    }).toEqual({ githubCalled: false, kept: true })
  })

  it('should_replace_the_folder_contents_when_an_overwrite_was_confirmed', async () => {
    // Arrange
    await fs.outputFile(path.join(outputPath, 'stale.txt'), 'old')
    let fetch = routedFetch(async () => jsonResponse(200, releaseBody()))

    // Act
    await installTemplateSource(pilot, outputPath, {
      apiBase: API_BASE,
      emptyFirst: true,
      fetch,
    })

    // Assert
    expect(await fs.pathExists(path.join(outputPath, 'stale.txt'))).toBe(false)
  })
})
