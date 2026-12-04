import path from 'node:path'

const FIRST_PRINTABLE_CHARACTER = 32
const WINDOWS_DRIVE = /^[a-z]:[\\/]/i
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
const WINDOWS_CHARACTERS = /[<>|"?*:]/
// oxlint-disable no-bitwise -- retain only ordinary permission bits
const PERMISSION_BITS = 0o777

let invalidCharacters = (name, platform) =>
  [...name].some(
    (character) => character.charCodeAt(0) < FIRST_PRINTABLE_CHARACTER
  ) ||
  (platform === 'win32' && WINDOWS_CHARACTERS.test(name))

// ZIP names always use POSIX separators, independently of the host OS.
let unsafeName = (name, platform) =>
  !name ||
  name.startsWith('/') ||
  name.includes('\\') ||
  invalidCharacters(name, platform) ||
  WINDOWS_DRIVE.test(name) ||
  name
    .split('/')
    .some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        (platform === 'win32' &&
          (/[. ]$/.test(part) || WINDOWS_DEVICE.test(part)))
    )

/**
 * Validate a GitHub template archive before writing, resolving file aliases
 * exclusively against archive entries. Windows receives regular copies of
 * file symlinks so scaffolding requires no elevated symlink privileges.
 * Directory links and link chains are deliberately unsupported.
 */
export let planTemplateFiles = (
  entries,
  folder,
  platform,
  { caseSensitive = platform !== 'win32' } = {}
) => {
  if (unsafeName(folder, platform) || folder.includes('/')) {
    throw new Error('Unsafe template folder')
  }
  let key = (name) => (caseSensitive ? name : name.toLowerCase())
  let byPath = new Map()
  for (let entry of entries) {
    // These team-only directories are already excluded from scaffolded projects.
    // Do not write them first: they can contain Windows-incompatible filenames.
    // Match cleanup's filesystem semantics, including case-insensitive volumes.
    if (
      ['.weaverse', '.github'].some(
        (internal) =>
          key(entry.path) === key(`${folder}/${internal}`) ||
          key(entry.path).startsWith(key(`${folder}/${internal}/`))
      )
    ) {
      continue
    }
    let name = entry.path.replace(/\/$/, '')
    if (
      unsafeName(name, platform) ||
      (name !== folder && !name.startsWith(`${folder}/`)) ||
      !['file', 'directory', 'symlink'].includes(entry.type)
    ) {
      throw new Error(`Unsafe template entry: ${entry.path}`)
    }
    if (byPath.has(key(name))) {
      throw new Error(`Duplicate template entry: ${name}`)
    }
    byPath.set(key(name), { ...entry, path: name })
  }
  let files = [...byPath.values()]
  for (let entry of files) {
    let parent = path.posix.dirname(entry.path)
    while (parent !== '.') {
      let ancestor = byPath.get(key(parent))
      if (ancestor && ancestor.type !== 'directory') {
        throw new Error(`Unsafe template parent: ${parent}`)
      }
      parent = path.posix.dirname(parent)
    }
    if (entry.type !== 'symlink') {
      continue
    }
    let target = entry.linkname
    if (
      !target ||
      target.startsWith('/') ||
      target.includes('\\') ||
      invalidCharacters(target, platform) ||
      WINDOWS_DRIVE.test(target)
    ) {
      throw new Error(`Unsafe template link: ${entry.path}`)
    }
    let resolved = path.posix.join(path.posix.dirname(entry.path), target)
    let source = byPath.get(key(resolved))
    // Retained files may not depend on internal folders omitted from the project.
    // Such links fail validation, rather than producing a broken scaffold.
    if (!resolved.startsWith(`${folder}/`) || source?.type !== 'file') {
      throw new Error(
        `Invalid template link target: ${entry.path} -> ${target}`
      )
    }
  }
  return files.map((entry) => {
    if (entry.type === 'symlink') {
      let source = byPath.get(
        key(path.posix.join(path.posix.dirname(entry.path), entry.linkname))
      )
      if (platform !== 'win32') {
        // Contents are moved out of the archive root after staging. Normalize
        // the link so references that leave and reenter that root stay local.
        return {
          ...entry,
          linkname: path.posix.relative(
            path.posix.dirname(entry.path),
            source.path
          ),
          mode: entry.mode & PERMISSION_BITS,
        }
      }
      return {
        ...entry,
        type: 'file',
        data: source.data,
        mode: source.mode & PERMISSION_BITS,
      }
    }
    return { ...entry, mode: entry.mode & PERMISSION_BITS }
  })
}
