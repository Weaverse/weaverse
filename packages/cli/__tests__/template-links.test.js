/* oxlint-disable no-magic-numbers -- archive modes and test fixture sizes */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'fs-extra'
import fetch from 'node-fetch'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEMPLATES } from '../src/constants/templates.js'
import { downloadAndExtractTemplate } from '../src/utils/download.js'
import { buildZip } from './helpers/zip.js'

vi.mock('node-fetch', () => ({ default: vi.fn() }))
const UNSAFE = /unsafe|link|target|duplicate/i
let sandbox
let output
let archive = (entries) => {
  let zip = buildZip(
    entries.map(({ path: name, data, mode }) =>
      mode === 0o12_0777 ? { name, symlink: data } : { name, data }
    )
  )
  vi.mocked(fetch).mockResolvedValue({
    ok: true,
    arrayBuffer: () => Promise.resolve(zip),
  })
}
let pilot = TEMPLATES.find((template) => template.name === 'pilot')

beforeEach(async () => {
  sandbox = await mkdtemp(path.join(tmpdir(), 'cli-template-links-'))
  output = path.join(sandbox, 'project')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await fs.remove(sandbox)
})

describe('template archive links', () => {
  it('should_copy_the_archive_target_on_windows_when_the_link_precedes_its_target', async () => {
    archive([
      { path: 'pilot-main/CLAUDE.md', data: 'AGENTS.md', mode: 0o12_0777 },
      { path: 'pilot-main/AGENTS.md', data: 'canonical instructions' },
    ])

    await downloadAndExtractTemplate(pilot, output, undefined, {
      platform: 'win32',
    })

    expect(await fs.readFile(path.join(output, 'CLAUDE.md'), 'utf8')).toBe(
      'canonical instructions'
    )
    expect(
      (await fs.lstat(path.join(output, 'CLAUDE.md'))).isSymbolicLink()
    ).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'should_preserve_relative_symlinks_on_posix',
    async () => {
      archive([
        { path: 'pilot-main/AGENTS.md', data: 'canonical instructions' },
        { path: 'pilot-main/CLAUDE.md', data: 'AGENTS.md', mode: 0o12_0777 },
      ])

      await downloadAndExtractTemplate(pilot, output)

      expect(await fs.readlink(path.join(output, 'CLAUDE.md'))).toBe(
        'AGENTS.md'
      )
    }
  )

  it.each([
    '../../outside.txt',
    '/outside.txt',
    'C:/outside.txt',
    '..\\outside.txt',
    'missing.md',
    'CLAUDE.md',
  ])(
    'should_write_nothing_when_the_link_target_is_invalid_%s',
    async (target) => {
      archive([
        { path: 'pilot-main/AGENTS.md', data: 'canonical instructions' },
        { path: 'pilot-main/CLAUDE.md', data: target, mode: 0o12_0777 },
      ])

      await expect(
        downloadAndExtractTemplate(pilot, output, undefined, {
          platform: 'win32',
        })
      ).rejects.toThrow(UNSAFE)

      expect(await fs.pathExists(path.join(output, 'AGENTS.md'))).toBe(false)
    }
  )

  it('should_reject_a_link_used_as_a_parent_directory', async () => {
    archive([
      { path: 'pilot-main/real.txt', data: 'file' },
      { path: 'pilot-main/alias', data: 'real.txt', mode: 0o12_0777 },
      { path: 'pilot-main/alias/child.txt', data: 'must not write' },
    ])

    await expect(downloadAndExtractTemplate(pilot, output)).rejects.toThrow(
      UNSAFE
    )

    expect(await fs.pathExists(path.join(output, 'real.txt'))).toBe(false)
  })

  it('should_keep_maison_when_the_template_is_explicitly_selected', async () => {
    let maison = TEMPLATES.find((template) => template.name === 'maison')
    archive([{ path: 'maison-main/package.json', data: '{"name":"maison"}' }])

    await downloadAndExtractTemplate(maison, output, undefined, {
      platform: 'win32',
    })

    expect(fetch).toHaveBeenCalledWith(
      'https://github.com/Weaverse/maison/archive/refs/heads/main.zip'
    )
    expect(
      JSON.parse(await fs.readFile(path.join(output, 'package.json'), 'utf8'))
        .name
    ).toBe('maison')
  })
})

describe('template link boundaries', () => {
  it.skipIf(process.platform === 'win32')(
    'should_keep_a_link_inside_the_project_when_its_target_reenters_the_archive_root',
    async () => {
      archive([
        { path: 'pilot-main/AGENTS.md', data: 'archive content' },
        {
          path: 'pilot-main/CLAUDE.md',
          data: '../pilot-main/AGENTS.md',
          mode: 0o12_0777,
        },
      ])

      await downloadAndExtractTemplate(pilot, output)

      expect(await fs.readlink(path.join(output, 'CLAUDE.md'))).toBe(
        'AGENTS.md'
      )
      expect(await fs.readFile(path.join(output, 'CLAUDE.md'), 'utf8')).toBe(
        'archive content'
      )
    }
  )

  it('should_resolve_nested_links_against_their_archive_directory', async () => {
    archive([
      {
        path: 'pilot-main/docs/CLAUDE.md',
        data: '../AGENTS.md',
        mode: 0o12_0777,
      },
      { path: 'pilot-main/AGENTS.md', data: 'archive content' },
    ])
    let hardLink = vi.spyOn(fs, 'link')
    let symlink = vi.spyOn(fs, 'symlink')

    await downloadAndExtractTemplate(pilot, output, undefined, {
      platform: 'win32',
    })

    expect(await fs.readFile(path.join(output, 'docs/CLAUDE.md'), 'utf8')).toBe(
      'archive content'
    )
    expect(hardLink).not.toHaveBeenCalled()
    expect(symlink).not.toHaveBeenCalled()
  })

  it('should_reject_cycles_without_writing_any_project_files', async () => {
    archive([
      { path: 'pilot-main/a', data: 'b', mode: 0o12_0777 },
      { path: 'pilot-main/b', data: 'a', mode: 0o12_0777 },
    ])

    await expect(downloadAndExtractTemplate(pilot, output)).rejects.toThrow(
      UNSAFE
    )

    expect(await fs.pathExists(output)).toBe(false)
  })

  it('should_reject_case_collisions_on_windows_before_writing', async () => {
    archive([
      { path: 'pilot-main/agents.md', data: 'first' },
      { path: 'pilot-main/AGENTS.md', data: 'second' },
    ])

    await expect(
      downloadAndExtractTemplate(pilot, output, undefined, {
        platform: 'win32',
      })
    ).rejects.toThrow(UNSAFE)

    expect(await fs.pathExists(output)).toBe(false)
  })

  it('should_preserve_an_existing_partial_project_when_the_archive_is_invalid', async () => {
    await fs.outputFile(path.join(output, 'keep.txt'), 'existing project')
    archive([
      { path: 'pilot-main/CLAUDE.md', data: '../../keep.txt', mode: 0o12_0777 },
    ])

    await expect(downloadAndExtractTemplate(pilot, output)).rejects.toThrow(
      UNSAFE
    )

    expect(await fs.readFile(path.join(output, 'keep.txt'), 'utf8')).toBe(
      'existing project'
    )
  })
})

it('should_skip_internal_team_files_before_creating_windows_paths', async () => {
  archive([
    { path: 'pilot-main/.weaverse/specs/meeting-00:00.md', data: 'internal' },
    { path: 'pilot-main/.github/workflows/ci.yml', data: 'internal' },
    { path: 'pilot-main/package.json', data: '{"name":"pilot"}' },
  ])

  await downloadAndExtractTemplate(pilot, output, undefined, {
    platform: 'win32',
  })

  expect((await fs.readdir(output)).sort()).toEqual(['package.json'])
})
