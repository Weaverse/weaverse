/* oxlint-disable no-magic-numbers -- archive modes and test fixture sizes */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import fs from 'fs-extra'
import fetch from 'node-fetch'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TEMPLATES } from '../src/constants/templates.js'
import { downloadAndExtractTemplate } from '../src/utils/download.js'
import { planTemplateFiles } from '../src/utils/template-files.js'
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

describe('platform-specific archive paths', () => {
  it.each(['.GitHub', '.WeAvErSe'])(
    'should_omit_internal_folder_variants_when_the_volume_ignores_case_%s',
    (folder) => {
      let entries = [
        { path: `pilot-main/${folder}/`, type: 'directory' },
        { path: `pilot-main/${folder}/instructions.md`, type: 'file' },
      ]

      let files = planTemplateFiles(entries, 'pilot-main', 'darwin', {
        caseSensitive: false,
      })

      expect(files).toEqual([])
    }
  )

  it.each(['.GitHub', '.WeAvErSe'])(
    'should_reject_links_into_internal_variants_when_the_volume_ignores_case_%s',
    (folder) => {
      let entries = [
        { path: `pilot-main/${folder}/instructions.md`, type: 'file' },
        {
          path: 'pilot-main/CLAUDE.md',
          type: 'symlink',
          linkname: `${folder}/instructions.md`,
        },
      ]

      let plan = () =>
        planTemplateFiles(entries, 'pilot-main', 'darwin', {
          caseSensitive: false,
        })

      expect(plan).toThrow('Invalid template link target')
    }
  )

  it.each(['.GitHub', '.WeAvErSe'])(
    'should_keep_distinct_folder_variants_when_the_volume_is_case_sensitive_%s',
    (folder) => {
      let entries = [
        { path: `pilot-main/${folder}/instructions.md`, type: 'file' },
        {
          path: 'pilot-main/CLAUDE.md',
          type: 'symlink',
          linkname: `${folder}/instructions.md`,
        },
      ]

      let files = planTemplateFiles(entries, 'pilot-main', 'darwin', {
        caseSensitive: true,
      })

      expect(files[1].linkname).toBe(`${folder}/instructions.md`)
    }
  )

  it.each(['.GitHub', '.WeAvErSe'])(
    'should_never_report_success_with_a_broken_link_after_internal_cleanup_%s',
    async (folder) => {
      await fs.writeFile(path.join(sandbox, 'case-probe'), '')
      let ignoresCase = await fs.pathExists(path.join(sandbox, 'CASE-PROBE'))
      archive([
        { path: `pilot-main/${folder}/instructions.md`, data: 'instructions' },
        {
          path: 'pilot-main/CLAUDE.md',
          data: `${folder}/instructions.md`,
          mode: 0o12_0777,
        },
      ])

      let creation = downloadAndExtractTemplate(pilot, output)

      if (process.platform === 'win32' || ignoresCase) {
        await expect(creation).rejects.toThrow('Invalid template link target')
        expect(await fs.pathExists(output)).toBe(false)
      } else {
        await creation
        expect(await fs.readFile(path.join(output, 'CLAUDE.md'), 'utf8')).toBe(
          'instructions'
        )
      }
    }
  )

  it.skipIf(process.platform === 'win32')(
    'should_resolve_target_casing_using_the_actual_destination_filesystem',
    async () => {
      await fs.writeFile(path.join(sandbox, 'case-probe'), '')
      let ignoresCase = await fs.pathExists(path.join(sandbox, 'CASE-PROBE'))
      archive([
        { path: 'pilot-main/AGENTS.md', data: 'archive content' },
        { path: 'pilot-main/CLAUDE.md', data: 'agents.md', mode: 0o12_0777 },
      ])

      let creation = downloadAndExtractTemplate(pilot, output)

      if (ignoresCase) {
        await creation
        expect(await fs.readFile(path.join(output, 'CLAUDE.md'), 'utf8')).toBe(
          'archive content'
        )
      } else {
        await expect(creation).rejects.toThrow('Invalid template link target')
      }
    }
  )

  it('should_resolve_colon_names_when_the_link_is_a_posix_filename', () => {
    let entries = [
      { path: 'pilot-main/c:notes', type: 'file' },
      { path: 'pilot-main/alias', type: 'symlink', linkname: 'c:notes' },
    ]

    let files = planTemplateFiles(entries, 'pilot-main', 'linux')

    expect(files[1].linkname).toBe('c:notes')
  })

  it.each(['aux.ts', 'con.tsx', 'note:1', 'trailing.', 'trailing '])(
    'should_preserve_posix_names_when_windows_would_reject_%s',
    (name) => {
      let entries = [{ path: `pilot-main/app/${name}`, type: 'file' }]

      let files = planTemplateFiles(entries, 'pilot-main', 'linux')

      expect(files[0].path).toBe(entries[0].path)
    }
  )

  it.each(['<', '>', '|', '"', '?', '*', ':'])(
    'should_reject_windows_characters_before_writing_when_name_contains_%s',
    (character) => {
      let entries = [{ path: `pilot-main/file${character}name`, type: 'file' }]

      let plan = () => planTemplateFiles(entries, 'pilot-main', 'win32')

      expect(plan).toThrow('Unsafe template entry')
    }
  )

  it('should_reject_collisions_when_the_destination_is_case_insensitive_on_posix', () => {
    let entries = ['A.ts', 'a.ts'].map((name) => ({
      path: `pilot-main/${name}`,
      type: 'file',
    }))

    let plan = () =>
      planTemplateFiles(entries, 'pilot-main', 'darwin', {
        caseSensitive: false,
      })

    expect(plan).toThrow('Duplicate template entry')
  })

  it('should_preserve_distinct_names_when_the_destination_is_case_sensitive_on_macos', () => {
    let entries = ['A.ts', 'a.ts'].map((name) => ({
      path: `pilot-main/${name}`,
      type: 'file',
    }))

    let files = planTemplateFiles(entries, 'pilot-main', 'darwin', {
      caseSensitive: true,
    })

    expect(files.map((file) => file.path)).toEqual(
      entries.map((entry) => entry.path)
    )
  })

  it.each(['.github', '.weaverse'])(
    'should_reject_a_retained_link_when_its_target_is_in_excluded_%s',
    async (folder) => {
      archive([
        { path: `pilot-main/${folder}/instructions.md`, data: 'internal' },
        {
          path: 'pilot-main/CLAUDE.md',
          data: `${folder}/instructions.md`,
          mode: 0o12_0777,
        },
      ])

      await expect(downloadAndExtractTemplate(pilot, output)).rejects.toThrow(
        'Invalid template link target'
      )

      expect(await fs.pathExists(output)).toBe(false)
    }
  )

  it('should_reject_collisions_before_writing_when_the_actual_volume_ignores_case', async () => {
    let probe = path.join(sandbox, 'case-probe')
    await fs.writeFile(probe, '')
    let ignoresCase = await fs.pathExists(path.join(sandbox, 'CASE-PROBE'))
    archive(
      ['A.ts', 'a.ts'].map((name) => ({
        path: `pilot-main/${name}`,
        data: name,
      }))
    )

    let creation = downloadAndExtractTemplate(pilot, output)

    if (ignoresCase) {
      await expect(creation).rejects.toThrow('Duplicate template entry')
      expect(await fs.pathExists(output)).toBe(false)
    } else {
      await creation
      expect((await fs.readdir(output)).sort()).toEqual(['A.ts', 'a.ts'])
    }
  })
})
