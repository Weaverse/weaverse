import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { originalPositionFor, TraceMap } from '@jridgewell/trace-mapping'
import {
  getJSDocTags,
  isExportAssignment,
  isExportDeclaration,
  isImportDeclaration,
  isInterfaceDeclaration,
  isMethodDeclaration,
  isPropertySignatureDeclaration,
  ScriptKind,
  SyntaxKind,
} from 'tsrs/ast'
import {
  collectPublishedFiles,
  getEsmExportNames,
  getPublishedPackages,
} from './public-packages.mjs'
import { getModifiers, parseSourceFile } from './source-parser.mjs'

let ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
let RUNTIME_REPORT = join(ROOT_DIR, 'api-reports', 'runtime-exports.api.md')
let PNPM = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
let TSRS = join(
  dirname(createRequire(import.meta.url).resolve('tsrs/package.json')),
  'bin',
  'tsrs'
)
const RUNTIME_JSON_BLOCK = /```json\n([\s\S]*?)\n```/
// Next's browser entry imports next/navigation, which is resolved by its bundler.
const NODE_ESM_EXCLUSIONS = new Set(['@weaverse/hydrogen/next'])
// @weaverse/cli is an ESM-only executable and @weaverse/biome only ships JSON,
// so neither participates in the dual ESM/CJS runtime contract.
const CJS_CONTRACT_EXCLUSIONS = new Set(['@weaverse/cli', '@weaverse/biome'])
let publishedPackages = getPublishedPackages(ROOT_DIR)
let typeEntrypoints = publishedPackages.flatMap((publishedPackage) =>
  publishedPackage.entrypoints
    .filter((entrypoint) => entrypoint.types)
    .map((entrypoint) => ({ publishedPackage, entrypoint }))
)
let scratchDir = mkdtempSync(join(tmpdir(), 'weaverse-packed-packages-'))
let consumerDir = join(scratchDir, 'consumer')

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    let path = join(directory, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
}

function run(command, args, options = {}) {
  let result = spawnSync(command, args, {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    ...options,
  })

  if (result.status !== 0) {
    let output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
    throw new Error(`${command} ${args.join(' ')} failed\n${output}`)
  }

  return result.stdout.trim()
}

function verifyIdentityMap(declarationFile, declarationMap, sourceFile) {
  let traceMap = new TraceMap(declarationMap)
  let lines = readFileSync(sourceFile, 'utf8').split('\n')

  for (let [lineIndex, line] of lines.entries()) {
    for (let column of new Set([0, Math.floor(line.length / 2), line.length])) {
      let position = originalPositionFor(traceMap, {
        line: lineIndex + 1,
        column,
      })
      if (position.line !== lineIndex + 1 || position.column !== column) {
        throw new Error(
          `Declaration map is not identity-preserving at ${declarationFile}:${lineIndex + 1}:${column}`
        )
      }
    }
  }
}

/**
 * React Router keeps its contexts in module state, so @weaverse/hydrogen must
 * import the application's copy. A separate SDK copy makes `useMatches()` and
 * `useLoaderData()` throw outside the app's router provider.
 */
function assertSharedReactRouter(appDir) {
  let appRequire = createRequire(join(appDir, 'package.json'))
  let sdkRequire = createRequire(
    realpathSync(appRequire.resolve('@weaverse/hydrogen/package.json'))
  )
  let appCopy = realpathSync(appRequire.resolve('react-router/package.json'))
  let sdkCopy = realpathSync(sdkRequire.resolve('react-router/package.json'))
  if (appCopy !== sdkCopy) {
    let version = (file) => JSON.parse(readFileSync(file, 'utf8')).version
    throw new Error(
      `@weaverse/hydrogen resolved its own react-router ${version(sdkCopy)} next to the app's ${version(appCopy)} in ${appDir}; react-router must be a peer dependency`
    )
  }
}

/**
 * A Next.js storefront imports only `@weaverse/hydrogen/next` and
 * `/next/server`, which never load React Router or Shopify Hydrogen, so those
 * peers must be optional: pnpm (and bun) install required peers on their own,
 * pulling an unused router into every Next.js app.
 */
function assertNextAppSkipsRouterPeers(appDir) {
  let appRequire = createRequire(join(appDir, 'package.json'))
  let sdkFile = realpathSync(
    appRequire.resolve('@weaverse/hydrogen/package.json')
  )
  // pnpm links each resolved peer next to the SDK in its virtual store
  // folder. The workspace's hoisted folder holds the router apps' copies, so
  // a plain node_modules lookup would find those.
  let linkedDir = join(dirname(sdkFile), '..', '..')
  for (let peer of ['react-router', '@shopify/hydrogen']) {
    if (existsSync(join(linkedDir, peer))) {
      throw new Error(
        `A Next.js app installing @weaverse/hydrogen also got ${peer} in ${appDir}; ${peer} must be an optional peer`
      )
    }
  }
  run(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      "await import('@weaverse/hydrogen/next/server')",
    ],
    { cwd: appDir }
  )
}

/**
 * Finds the package.json Node would load for `packageName` from `fromFile`,
 * through the node_modules lookup paths, so packages whose `exports` omit
 * `./package.json` (such as @weaverse/experiments) are found too.
 */
function findPackageFile(fromFile, packageName) {
  for (let lookupPath of createRequire(fromFile).resolve.paths(packageName)) {
    let packageFile = join(lookupPath, packageName, 'package.json')
    if (existsSync(packageFile)) {
      return realpathSync(packageFile)
    }
  }
  throw new Error(`Cannot find ${packageName} from ${fromFile}`)
}

/**
 * React keeps hooks state in module scope, so every @weaverse/* package an app
 * installs must import the app's `react` and `react-dom`. A second copy makes
 * the SDK's hooks throw "Invalid hook call" inside the app's tree.
 */
function assertSharedReact(appDir) {
  let appFile = join(appDir, 'package.json')
  // Each @weaverse/* package resolves from the package that depends on it,
  // starting with the ones the app installs directly.
  let pending = Object.keys(
    JSON.parse(readFileSync(appFile, 'utf8')).dependencies
  )
    .filter((dependency) => dependency.startsWith('@weaverse/'))
    .map((dependency) => [dependency, appFile])
  let seen = new Set()
  while (pending.length > 0) {
    let [packageName, parentFile] = pending.pop()
    let packageFile = findPackageFile(parentFile, packageName)
    if (seen.has(packageFile)) {
      continue
    }
    seen.add(packageFile)
    let packageJson = JSON.parse(readFileSync(packageFile, 'utf8'))
    let declared = {
      ...packageJson.peerDependencies,
      ...packageJson.dependencies,
    }
    for (let singleton of ['react', 'react-dom']) {
      if (!declared[singleton]) {
        continue
      }
      let appCopy = findPackageFile(appFile, singleton)
      let packageCopy = findPackageFile(packageFile, singleton)
      if (appCopy !== packageCopy) {
        let version = (file) => JSON.parse(readFileSync(file, 'utf8')).version
        throw new Error(
          `${packageName} resolved its own ${singleton} ${version(packageCopy)} next to the app's ${version(appCopy)} in ${appDir}; ${singleton} must be a peer dependency`
        )
      }
    }
    for (let dependency of Object.keys(packageJson.dependencies ?? {})) {
      if (dependency.startsWith('@weaverse/')) {
        pending.push([dependency, packageFile])
      }
    }
  }
}

function normalizeEntry(entryFile) {
  return entryFile.startsWith('./') ? entryFile.slice(2) : entryFile
}

/**
 * Internal @weaverse/* dependencies are always pinned to exact versions, so an
 * exact match is the only range shape that has to be understood here. Anything
 * else is treated as incompatible and left un-overridden rather than silently
 * redirected to a version the declaring package never asked for.
 */
function acceptsPackedVersion(range, packedVersion) {
  return range === packedVersion
}

/**
 * Node decides a file's module format from its extension and the nearest
 * package.json `type`, not from its syntax. Classify the same way so a `.js`
 * require target inside a `type: "module"` package is rejected even when it
 * happens to contain no import/export statement.
 */
function getNodeModuleFormat(artifactFile, packedPackageJson) {
  if (artifactFile.endsWith('.cjs')) {
    return 'commonjs'
  }
  if (artifactFile.endsWith('.mjs')) {
    return 'module'
  }
  return packedPackageJson.type === 'module' ? 'module' : 'commonjs'
}

function hasEsmSyntax(sourceFile) {
  return sourceFile.statements.some((statement) => {
    if (
      isImportDeclaration(statement) ||
      isExportDeclaration(statement) ||
      isExportAssignment(statement)
    ) {
      return true
    }
    let modifiers = getModifiers(statement)
    return Boolean(
      modifiers?.some((modifier) => modifier.kind === SyntaxKind.ExportKeyword)
    )
  })
}

function assertCommonJsArtifact(specifier, artifactFile, packedPackageJson) {
  if (getNodeModuleFormat(artifactFile, packedPackageJson) !== 'commonjs') {
    throw new Error(
      `${specifier} points its require condition at the ES module ${artifactFile}`
    )
  }

  let sourceFile = parseSourceFile(
    artifactFile,
    ScriptKind.JS,
    readFileSync(artifactFile, 'utf8')
  )

  if (hasEsmSyntax(sourceFile)) {
    throw new Error(
      `${specifier} points its require condition at ${artifactFile}, which contains ES module syntax`
    )
  }
}

// `@weaverse/hydrogen/next` and `/next/server` are imported by Server
// Components too (root layouts, section schemas), so they must never evaluate
// React client APIs. Their entry files and every local chunk they load must
// stay free of React client code; client code is reached only through the
// Next.js adapter's client boundary, which must keep the `'use client'`
// directive that makes the bundler treat it as client code.
const NEXT_CLIENT_BOUNDARY = /^next-client-boundary\.m?js$/
const NEXT_CLIENT_ONLY_CODE =
  /\bcreateContext\b|@weaverse\/react|['"]react['"]|['"]react\/jsx-runtime['"]|['"]next\/navigation['"]/
const USE_CLIENT_FIRST = /^\s*['"]use client['"]/
// The component manifest generator is build-time tooling. Only these entries
// may expose it, so storefront code never loads it.
const MANIFEST_ENTRIES = new Set([
  '@weaverse/schema/manifest',
  '@weaverse/hydrogen/manifest',
])
const HYDROGEN_NEXT_ENTRIES = [
  'next.mjs',
  'next.js',
  'next-server.mjs',
  'next-server.js',
]
const LOCAL_CHUNK_IMPORT =
  /(?:from|import|require\()\s*['"](\.\/[^'"]+\.m?js)['"]/g

function assertHydrogenNextServerSafe(packedFolder) {
  let distDir = join(packedFolder, 'dist')
  let boundaries = readdirSync(distDir).filter((file) =>
    NEXT_CLIENT_BOUNDARY.test(file)
  )
  if (boundaries.length !== 2) {
    throw new Error(
      `@weaverse/hydrogen must ship next-client-boundary.mjs and next-client-boundary.js, found: ${boundaries.join(', ') || 'none'}`
    )
  }
  for (let boundary of boundaries) {
    if (!USE_CLIENT_FIRST.test(readFileSync(join(distDir, boundary), 'utf8'))) {
      throw new Error(
        `@weaverse/hydrogen dist/${boundary} lost its 'use client' directive`
      )
    }
  }

  for (let entry of HYDROGEN_NEXT_ENTRIES) {
    let pending = [entry]
    let seen = new Set()
    while (pending.length > 0) {
      let file = pending.pop()
      // The client boundary is a client reference for Server Components, so
      // the walk stops there instead of reading its React imports.
      if (seen.has(file) || NEXT_CLIENT_BOUNDARY.test(file)) {
        continue
      }
      seen.add(file)
      let source = readFileSync(join(distDir, file), 'utf8')
      if (NEXT_CLIENT_ONLY_CODE.test(source)) {
        throw new Error(
          `@weaverse/hydrogen dist/${entry} loads client-only code through dist/${file}, which breaks React Server Components`
        )
      }
      for (let match of source.matchAll(LOCAL_CHUNK_IMPORT)) {
        pending.push(match[1].slice(2))
      }
    }
  }
}

function hasInterfaceProperty(declarationFile, interfaceName, propertyName) {
  let sourceFile = parseSourceFile(
    declarationFile,
    ScriptKind.TS,
    readFileSync(declarationFile, 'utf8')
  )
  let found = false

  function visit(node) {
    if (
      isInterfaceDeclaration(node) &&
      node.name.text === interfaceName &&
      node.members.some(
        (member) =>
          isPropertySignatureDeclaration(member) &&
          member.name?.getText(sourceFile) === propertyName
      )
    ) {
      found = true
    }
    node.forEachChild(visit)
  }

  visit(sourceFile)
  return found
}

function hasDeprecatedMember(
  declarationFile,
  memberName,
  memberKind,
  migrationTarget
) {
  let sourceFile = parseSourceFile(
    declarationFile,
    ScriptKind.TS,
    readFileSync(declarationFile, 'utf8')
  )
  let found = false

  function visit(node) {
    let kindMatches =
      (memberKind === 'property' && isPropertySignatureDeclaration(node)) ||
      (memberKind === 'method' && isMethodDeclaration(node))
    if (kindMatches && node.name?.getText(sourceFile) === memberName) {
      found = getJSDocTags(node).some(
        (tag) =>
          tag.kind === SyntaxKind.JSDocDeprecatedTag &&
          tag.getText(sourceFile).includes(migrationTarget)
      )
    }
    node.forEachChild(visit)
  }

  visit(sourceFile)
  return found
}

try {
  mkdirSync(consumerDir, { recursive: true })

  let packedDependencies = {}
  for (let publishedPackage of publishedPackages) {
    let { folderName, folder, packageJson } = publishedPackage
    let tarball = join(scratchDir, `${folderName}.tgz`)

    run(PNPM, ['pack', '--out', tarball], { cwd: folder })
    packedDependencies[packageJson.name] = `file:${tarball}`
  }

  // Transitive @weaverse/* dependencies must resolve to the packed tarballs too,
  // otherwise the registry copies mask packaging regressions such as a missing
  // `require` condition reached through the @weaverse/hydrogen CJS build.
  // Overriding a declared range would also hide incompatible internal pins, so
  // only redirect edges whose declared range still accepts the packed version.
  let packedVersions = new Map(
    publishedPackages.map((publishedPackage) => [
      publishedPackage.packageJson.name,
      publishedPackage.packageJson.version,
    ])
  )
  let packedOverrides = {}
  let skippedOverrides = []

  for (let publishedPackage of publishedPackages) {
    for (let [dependency, range] of Object.entries(
      publishedPackage.packageJson.dependencies ?? {}
    )) {
      let packedVersion = packedVersions.get(dependency)
      if (!packedVersion) {
        continue
      }

      let edge = `${publishedPackage.packageJson.name}>${dependency}`
      if (acceptsPackedVersion(range, packedVersion)) {
        packedOverrides[edge] = packedDependencies[dependency]
      } else {
        skippedOverrides.push(
          `${edge}@${range} does not accept packed ${packedVersion}`
        )
      }
    }
  }

  let rootPackageJson = JSON.parse(
    readFileSync(join(ROOT_DIR, 'package.json'), 'utf8')
  )
  packedDependencies['@types/react'] =
    rootPackageJson.devDependencies['@types/react']
  packedDependencies['@types/react-dom'] =
    rootPackageJson.devDependencies['@types/react-dom']
  // React apps install React themselves; the SDK packages take it as a peer.
  packedDependencies.react = rootPackageJson.devDependencies.react
  packedDependencies['react-dom'] = rootPackageJson.devDependencies['react-dom']
  // `next` is an optional peer of the Next.js adapter in @weaverse/hydrogen; a
  // Next.js storefront always has it, and the adapter imports `next/navigation`.
  packedDependencies.next = JSON.parse(
    readFileSync(join(ROOT_DIR, 'packages', 'hydrogen', 'package.json'), 'utf8')
  ).devDependencies.next
  // React Router apps install it themselves and @weaverse/hydrogen takes it as
  // a peer. Use the version this workspace resolved, so a run with React
  // Router 7 forced checks 7 and the default lock checks 8. No override: the
  // SDK must share the app's copy on its own.
  let reactRouterVersion = JSON.parse(
    readFileSync(
      createRequire(
        join(ROOT_DIR, 'packages', 'hydrogen', 'package.json')
      ).resolve('react-router/package.json'),
      'utf8'
    )
  ).version
  packedDependencies['react-router'] = reactRouterVersion
  // Hydrogen storefronts install @shopify/hydrogen themselves; it is an
  // optional peer of @weaverse/hydrogen, which Next.js apps can skip.
  packedDependencies['@shopify/hydrogen'] = JSON.parse(
    readFileSync(join(ROOT_DIR, 'packages', 'hydrogen', 'package.json'), 'utf8')
  ).devDependencies['@shopify/hydrogen']

  writeFileSync(
    join(consumerDir, 'package.json'),
    `${JSON.stringify(
      {
        private: true,
        type: 'module',
        packageManager: 'pnpm@11.1.2',
        dependencies: packedDependencies,
      },
      null,
      2
    )}\n`
  )
  if (skippedOverrides.length > 0) {
    console.log(
      `Leaving registry resolution in place for incompatible internal pins:\n  ${skippedOverrides.join('\n  ')}`
    )
  }
  let overridesYaml = `overrides:\n${Object.entries(packedOverrides)
    .map(([edge, specifier]) => `  '${edge}': '${specifier}'`)
    .join('\n')}\n`
  let installArgs = [
    'install',
    '--prefer-offline',
    '--ignore-scripts',
    '--strict-peer-dependencies=false',
  ]
  writeFileSync(join(consumerDir, 'pnpm-workspace.yaml'), overridesYaml)
  run(PNPM, installArgs, { cwd: consumerDir })
  assertSharedReactRouter(consumerDir)
  assertSharedReact(consumerDir)

  // One workspace with an app per supported React Router major, plus an app on
  // the lowest supported React. Each app must get SDK packages bound to its own
  // router and React, which only peer dependencies allow; regular dependencies
  // give every app the same copy.
  let hydrogenPackageJson = publishedPackages.find(
    ({ packageJson }) => packageJson.name === '@weaverse/hydrogen'
  ).packageJson
  let supportedRange =
    hydrogenPackageJson.peerDependencies?.['react-router'] ??
    hydrogenPackageJson.dependencies?.['react-router']
  let routerMajors = [...supportedRange.matchAll(/\^(?<major>\d+)/g)].map(
    (match) => match.groups.major
  )
  let supportedReact =
    hydrogenPackageJson.peerDependencies?.react ??
    hydrogenPackageJson.dependencies?.react
  let lowestReact = `${supportedReact.match(/>=\s*(?<major>\d+)/).groups.major}.0.0`
  let majorsDir = join(scratchDir, 'supported-versions')
  mkdirSync(majorsDir)
  writeFileSync(
    join(majorsDir, 'package.json'),
    `${JSON.stringify({ private: true, packageManager: 'pnpm@11.1.2' })}\n`
  )
  writeFileSync(
    join(majorsDir, 'pnpm-workspace.yaml'),
    `packages:\n  - 'apps/*'\n${overridesYaml}`
  )
  for (let major of routerMajors) {
    let appDir = join(majorsDir, 'apps', `react-router-${major}`)
    mkdirSync(appDir, { recursive: true })
    writeFileSync(
      join(appDir, 'package.json'),
      `${JSON.stringify({
        name: `react-router-${major}`,
        private: true,
        dependencies: {
          '@weaverse/hydrogen': packedDependencies['@weaverse/hydrogen'],
          react: rootPackageJson.devDependencies.react,
          'react-dom': rootPackageJson.devDependencies['react-dom'],
          'react-router': reactRouterVersion.startsWith(`${major}.`)
            ? reactRouterVersion
            : `^${major}`,
        },
      })}\n`
    )
  }
  // Its own install: in the router apps' workspace, pnpm would dedupe the SDK
  // onto the instance that already has React Router linked.
  let nextOnlyDir = join(scratchDir, 'next-only')
  mkdirSync(nextOnlyDir, { recursive: true })
  writeFileSync(join(nextOnlyDir, 'pnpm-workspace.yaml'), overridesYaml)
  writeFileSync(
    join(nextOnlyDir, 'package.json'),
    `${JSON.stringify({
      name: 'next-only',
      private: true,
      dependencies: {
        '@weaverse/hydrogen': packedDependencies['@weaverse/hydrogen'],
        next: packedDependencies.next,
        react: rootPackageJson.devDependencies.react,
        'react-dom': rootPackageJson.devDependencies['react-dom'],
      },
    })}\n`
  )
  let lowestReactDir = join(majorsDir, 'apps', `react-${lowestReact}`)
  mkdirSync(lowestReactDir, { recursive: true })
  writeFileSync(
    join(lowestReactDir, 'package.json'),
    `${JSON.stringify({
      name: `react-${lowestReact}`,
      private: true,
      dependencies: {
        '@weaverse/hydrogen': packedDependencies['@weaverse/hydrogen'],
        react: lowestReact,
        'react-dom': lowestReact,
        'react-router': reactRouterVersion,
      },
    })}\n`
  )
  run(PNPM, installArgs, { cwd: majorsDir })
  run(PNPM, installArgs, { cwd: nextOnlyDir })
  for (let major of routerMajors) {
    let appDir = join(majorsDir, 'apps', `react-router-${major}`)
    assertSharedReactRouter(appDir)
    assertSharedReact(appDir)
  }
  assertSharedReact(lowestReactDir)
  assertNextAppSkipsRouterPeers(nextOnlyDir)

  for (let publishedPackage of publishedPackages) {
    let { packageJson } = publishedPackage
    let packedFolder = join(
      consumerDir,
      'node_modules',
      ...packageJson.name.split('/')
    )
    let packedPackageJson = JSON.parse(
      readFileSync(join(packedFolder, 'package.json'), 'utf8')
    )
    if (packageJson.name === '@weaverse/hydrogen') {
      assertHydrogenNextServerSafe(packedFolder)
    }
    let entryFiles = collectPublishedFiles(packedPackageJson.exports)

    for (let field of ['main', 'module', 'types', 'typings']) {
      if (packedPackageJson[field]) {
        entryFiles.add(packedPackageJson[field])
      }
    }
    collectPublishedFiles(packedPackageJson.bin, entryFiles)

    for (let entryFile of entryFiles) {
      if (!existsSync(join(packedFolder, normalizeEntry(entryFile)))) {
        throw new Error(
          `${packageJson.name} is missing packed entry ${entryFile}`
        )
      }
    }

    if (!CJS_CONTRACT_EXCLUSIONS.has(packageJson.name)) {
      for (let entrypoint of publishedPackage.entrypoints) {
        if (!entrypoint.require) {
          throw new Error(
            `${entrypoint.specifier} has no require condition, so CommonJS consumers fail with ERR_PACKAGE_PATH_NOT_EXPORTED`
          )
        }
        assertCommonJsArtifact(
          entrypoint.specifier,
          join(packedFolder, normalizeEntry(entrypoint.require)),
          packedPackageJson
        )

        // A `type: "module"` package must ship CommonJS declarations for its
        // require branch. Reusing the ESM `.d.ts` makes TypeScript reject
        // CommonJS consumers with TS1479 under `module: node16`/`node18`.
        if (
          packedPackageJson.type === 'module' &&
          entrypoint.requireTypes &&
          !entrypoint.requireTypes.endsWith('.d.cts')
        ) {
          throw new Error(
            `${entrypoint.specifier} resolves require-condition types to ${entrypoint.requireTypes}, which TypeScript reads as ESM`
          )
        }
      }
    }

    for (let entrypoint of publishedPackage.entrypoints) {
      for (let declaration of [entrypoint.types, entrypoint.requireTypes]) {
        if (
          declaration &&
          !existsSync(join(packedFolder, normalizeEntry(declaration)))
        ) {
          throw new Error(
            `${entrypoint.specifier} is missing packed declaration ${declaration}`
          )
        }
      }
    }

    let declarationFolders = new Set(
      publishedPackage.entrypoints
        .filter((entrypoint) => entrypoint.types)
        .map((entrypoint) =>
          dirname(join(packedFolder, normalizeEntry(entrypoint.types)))
        )
    )
    let declarationFiles = [...declarationFolders].flatMap((folder) =>
      walk(folder).filter((file) => file.endsWith('.d.ts'))
    )
    let packedPrefix = `${resolve(packedFolder)}${sep}`

    for (let declarationFile of declarationFiles) {
      let mapFile = `${declarationFile}.map`
      if (!existsSync(mapFile)) {
        throw new Error(`${packageJson.name} is missing ${mapFile}`)
      }

      let declarationMap = JSON.parse(readFileSync(mapFile, 'utf8'))
      for (let source of declarationMap.sources) {
        let target = resolve(
          dirname(mapFile),
          declarationMap.sourceRoot ?? '',
          source
        )
        if (!(target.startsWith(packedPrefix) && existsSync(target))) {
          throw new Error(
            `${packageJson.name} declaration map points outside its tarball: ${source}`
          )
        }
        if (!target.includes(`${sep}src${sep}`)) {
          throw new Error(
            `${packageJson.name} declaration map does not target authored source: ${source}`
          )
        }
        if (target.endsWith('.d.ts')) {
          verifyIdentityMap(declarationFile, declarationMap, target)
        }
      }
    }

    if (packageJson.name === '@weaverse/schema') {
      let validationDeclaration = declarationFiles.find((file) =>
        file.endsWith(`${sep}validation.d.ts`)
      )
      if (
        !(
          validationDeclaration &&
          hasInterfaceProperty(validationDeclaration, 'BasicInput', 'sensitive')
        )
      ) {
        throw new Error(
          '@weaverse/schema packed declarations are missing BasicInput.sensitive'
        )
      }
    }
  }

  let deprecationRequirements = {
    '@weaverse/hydrogen': [['enabledOn', 'property', 'enabled']],
    '@weaverse/schema': [
      ['enabledOn', 'property', 'enabled'],
      ['inspector', 'property', 'settings'],
      ['enabledOn', 'method', 'enabled'],
    ],
  }

  for (let [packageName, requirements] of Object.entries(
    deprecationRequirements
  )) {
    let publishedPackage = publishedPackages.find(
      (candidate) => candidate.packageJson.name === packageName
    )
    let declarationFiles = publishedPackage.entrypoints
      .filter((entrypoint) => entrypoint.types)
      .flatMap((entrypoint) => {
        let entryFile = join(
          consumerDir,
          'node_modules',
          ...packageName.split('/'),
          normalizeEntry(entrypoint.types)
        )
        return walk(dirname(entryFile)).filter((file) => file.endsWith('.d.ts'))
      })

    for (let [memberName, memberKind, migrationTarget] of requirements) {
      if (
        !declarationFiles.some((file) =>
          hasDeprecatedMember(file, memberName, memberKind, migrationTarget)
        )
      ) {
        throw new Error(
          `${packageName} lost ${memberName} ${memberKind} migration guidance`
        )
      }
    }
  }

  let runtimeJson = readFileSync(RUNTIME_REPORT, 'utf8').match(
    RUNTIME_JSON_BLOCK
  )?.[1]
  if (!runtimeJson) {
    throw new Error('Runtime export report does not contain a JSON block')
  }
  let runtimeExports = JSON.parse(runtimeJson)
  for (let [specifier, names] of Object.entries(runtimeExports)) {
    if (
      !MANIFEST_ENTRIES.has(specifier) &&
      names.includes('generateComponentManifest')
    ) {
      throw new Error(
        `${specifier} must not expose the build-only manifest generator`
      )
    }
  }
  let esmEntrypoints = typeEntrypoints.filter(
    ({ entrypoint }) => entrypoint.import
  )
  let cjsEntrypoints = typeEntrypoints.filter(
    ({ entrypoint }) => entrypoint.require
  )

  for (let { publishedPackage, entrypoint } of esmEntrypoints) {
    let packedModule = join(
      consumerDir,
      'node_modules',
      ...publishedPackage.packageJson.name.split('/'),
      normalizeEntry(entrypoint.import)
    )
    let actual = getEsmExportNames(packedModule, (specifier) => {
      let exports = runtimeExports[specifier]
      if (!exports) {
        throw new Error(`Cannot resolve runtime exports for ${specifier}`)
      }
      return exports
    })
    if (
      JSON.stringify(actual) !==
      JSON.stringify(runtimeExports[entrypoint.specifier])
    ) {
      throw new Error(`Runtime exports changed for ${entrypoint.specifier}`)
    }
  }

  let runtimeCheck = `let expected = ${JSON.stringify(runtimeExports)}

function verify(specifier, runtimeModule) {
  let expectedNames = expected[specifier]
  let actual = Object.keys(runtimeModule)
    .filter(
      (name) =>
        !['default', 'module.exports'].includes(name) || expectedNames.includes(name)
    )
    .sort()
  if (JSON.stringify(actual) !== JSON.stringify(expectedNames)) {
    throw new Error(
      \`Runtime exports changed for \${specifier}: expected \${expectedNames.join(', ')}, received \${actual.join(', ')}\`
    )
  }
}
`
  let executableEsmEntrypoints = esmEntrypoints.filter(
    ({ entrypoint }) => !NODE_ESM_EXCLUSIONS.has(entrypoint.specifier)
  )
  writeFileSync(
    join(consumerDir, 'runtime.mjs'),
    `${executableEsmEntrypoints
      .map(({ publishedPackage, entrypoint }, index) => {
        let modulePath = join(
          consumerDir,
          'node_modules',
          ...publishedPackage.packageJson.name.split('/'),
          normalizeEntry(entrypoint.import)
        )
        return `import * as runtime${index} from '${pathToFileURL(modulePath).href}'`
      })
      .join('\n')}\n\n${runtimeCheck}\n${executableEsmEntrypoints
      .map(
        ({ entrypoint }, index) =>
          `verify('${entrypoint.specifier}', runtime${index})`
      )
      .join('\n')}\n`
  )
  writeFileSync(
    join(consumerDir, 'runtime.cjs'),
    `${runtimeCheck}\n${cjsEntrypoints
      .map(
        ({ entrypoint }) =>
          `verify('${entrypoint.specifier}', require('${entrypoint.specifier}'))`
      )
      .join('\n')}\n`
  )
  run(process.execPath, ['runtime.mjs'], { cwd: consumerDir })
  run(process.execPath, ['runtime.cjs'], { cwd: consumerDir })
  writeFileSync(
    join(consumerDir, 'image-focal-point.mjs'),
    readFileSync(
      join(ROOT_DIR, 'scripts/fixtures/image-focal-point.mjs'),
      'utf8'
    )
  )
  run(process.execPath, ['image-focal-point.mjs'], { cwd: consumerDir })
  writeFileSync(
    join(consumerDir, 'manifest-runtime.mjs'),
    `for (let specifier of ['@weaverse/schema/manifest', '@weaverse/hydrogen/manifest']) {
  let { generateComponentManifest } = await import(specifier)
  let artifact = await generateComponentManifest(
    [{ schema: { type: 'hero', title: 'Hero' } }],
    { source: { name: 'packed-consumer', revision: 'abc123' } }
  )
  if (
    artifact.hash !==
    'sha256:03c8db23865fd426237481016f5f7f24f6b6ead22a4420e8ba374a537400902b'
  ) {
    throw new Error(\`Unexpected component manifest hash from \${specifier}: \${artifact.hash}\`)
  }
}
`
  )
  run(process.execPath, ['manifest-runtime.mjs'], { cwd: consumerDir })
  writeFileSync(
    join(consumerDir, 'manifest-runtime.cjs'),
    `let { createSchema } = require('@weaverse/schema')
let { generateComponentManifest } = require('@weaverse/schema/manifest')

let schema = createSchema({ type: 'hero', title: 'Hero' })

async function main() {
  for (let generate of [
    generateComponentManifest,
    require('@weaverse/hydrogen/manifest').generateComponentManifest,
  ]) {
    let artifact = await generate([{ schema }], {
      source: { name: 'packed-consumer', revision: 'abc123' },
    })
    if (
      artifact.hash !==
      'sha256:03c8db23865fd426237481016f5f7f24f6b6ead22a4420e8ba374a537400902b'
    ) {
      throw new Error(\`Unexpected component manifest hash: \${artifact.hash}\`)
    }
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
`
  )
  run(process.execPath, ['manifest-runtime.cjs'], { cwd: consumerDir })

  writeFileSync(
    join(consumerDir, 'index.ts'),
    `${typeEntrypoints
      .map(
        ({ entrypoint }, index) =>
          `import * as api${index} from '${entrypoint.specifier}'`
      )
      .join('\n')}
import type {
  ComponentAvailabilityContext as HydrogenAvailabilityContext,
  Resolvable as HydrogenResolvable,
} from '@weaverse/hydrogen/internal'
import type { WeaverseImage as CoreImage } from '@weaverse/core'
import type { WeaverseImage as ReactImage } from '@weaverse/react'
import type { WeaverseImage as HydrogenImage } from '@weaverse/hydrogen'
import type {
  BasicInput,
  ComponentAvailabilityContext,
  HeadingInput,
  Resolvable,
  SchemaType,
} from '@weaverse/schema'
import {
  type ComponentManifestArtifact,
  generateComponentManifest,
} from '@weaverse/schema/manifest'

let modules = [${typeEntrypoints.map((_, index) => `api${index}`).join(', ')}]
let legacyImage: CoreImage = {
  id: 'image-1', url: '/image.jpg', altText: '',
  width: 1200, height: 800, previewSrc: '/preview.jpg',
}
let coreImage: CoreImage = { ...legacyImage, focalPoint: { x: 0.8, y: 0.3 } }
let reactImage: ReactImage = { ...legacyImage, focalPoint: { x: 0, y: 1 } }
let hydrogenImage: HydrogenImage = { ...legacyImage, focalPoint: { x: 1, y: 0 } }
let compatibleImages: HydrogenImage[] = [legacyImage, coreImage, reactImage, hydrogenImage]
// @ts-expect-error Both coordinates are required when a focal point is present.
let incompletePoint: CoreImage['focalPoint'] = { x: 0.5 }
// @ts-expect-error Coordinates are numbers, not percentage strings.
let stringPoint: HydrogenImage['focalPoint'] = { x: '80%', y: 0.3 }
void [compatibleImages, incompletePoint, stringPoint]
let heading: HeadingInput = {
  type: 'heading',
  label: 'Compatibility heading',
  customProperty: true,
}
let input: BasicInput = {
  type: 'text',
  name: 'title',
  condition: 'data.showTitle',
  defaultValue: Symbol('legacy value'),
}
let componentSchema: SchemaType = {
  type: 'compatibility-section',
  title: 'Compatibility section',
  enabledOn: { pages: ['PRODUCT'], groups: ['body'] },
  settings: [{ group: 'Content', inputs: [heading, input] }],
}
let enabled: Resolvable<boolean, ComponentAvailabilityContext> = ({ page }) =>
  page.type === 'PRODUCT'
let hydrogenEnabled: HydrogenResolvable<
  boolean,
  HydrogenAvailabilityContext
> = enabled
let manifestArtifact: Promise<ComponentManifestArtifact> =
  generateComponentManifest(
    [{ schema: componentSchema }],
    { source: { name: 'consumer', revision: 'abc123' } }
  )

void [modules, componentSchema, hydrogenEnabled, manifestArtifact]
`
  )
  writeFileSync(
    join(consumerDir, 'consumer.cts'),
    `import { Weaverse } from '@weaverse/core'
import { assignVariant } from '@weaverse/experiments'
import { createExposureTracker } from '@weaverse/experiments/react'
import { getExperiments } from '@weaverse/experiments/server'
import { WeaverseClient } from '@weaverse/hydrogen/react-router'
import { createWeaverseNextClient } from '@weaverse/hydrogen/next'
import { createWeaverseNextServerClient } from '@weaverse/hydrogen/next/server'
import { WeaverseRoot } from '@weaverse/react'
import { createSchema } from '@weaverse/schema'
import { generateComponentManifest } from '@weaverse/schema/manifest'

void [
  Weaverse,
  assignVariant,
  createExposureTracker,
  getExperiments,
  WeaverseClient,
  createWeaverseNextClient,
  createWeaverseNextServerClient,
  WeaverseRoot,
  createSchema,
  generateComponentManifest,
]
`
  )
  writeFileSync(
    join(consumerDir, 'strict.ts'),
    `import type { SchemaType } from '@weaverse/schema'

// @ts-expect-error Strict consumers reject legacy null fields.
let invalidStrictSchema: SchemaType = { title: null, type: null }
void invalidStrictSchema
`
  )
  writeFileSync(
    join(consumerDir, 'loose.ts'),
    `import type { SchemaType } from '@weaverse/schema'

let legacyLooseSchema: SchemaType = { title: null, type: null }
void legacyLooseSchema
`
  )

  for (let strict of [true, false]) {
    let configPath = join(
      consumerDir,
      `tsconfig.${strict ? 'strict' : 'loose'}.json`
    )
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          compilerOptions: {
            target: 'ES2022',
            module: 'NodeNext',
            moduleResolution: 'NodeNext',
            strict,
            noEmit: true,
            skipLibCheck: true,
            jsx: 'react-jsx',
          },
          files: [
            'index.ts',
            'consumer.cts',
            strict ? 'strict.ts' : 'loose.ts',
          ],
        },
        null,
        2
      )}\n`
    )
    run(process.execPath, [TSRS, '--project', configPath], { cwd: consumerDir })
  }

  // `module: node16` is the stable CommonJS mode most consumers pin. Unlike
  // NodeNext it refuses to require an ESM declaration file, so this is the mode
  // that proves each require condition ships real CommonJS types. Only the
  // dual-format Weaverse packages are covered here; third-party declarations
  // are out of this contract's scope, so `skipLibCheck` stays on.
  writeFileSync(
    join(consumerDir, 'node16-consumer.cts'),
    `import { Weaverse } from '@weaverse/core'
import { assignVariant } from '@weaverse/experiments'
import { createExposureTracker } from '@weaverse/experiments/react'
import { getExperiments } from '@weaverse/experiments/server'
import { WeaverseRoot } from '@weaverse/react'
import { createSchema } from '@weaverse/schema'
import { generateComponentManifest } from '@weaverse/schema/manifest'

void [
  Weaverse,
  assignVariant,
  createExposureTracker,
  getExperiments,
  WeaverseRoot,
  createSchema,
  generateComponentManifest,
]
`
  )
  let node16Config = join(consumerDir, 'tsconfig.node16.json')
  writeFileSync(
    node16Config,
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'node16',
          moduleResolution: 'node16',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          jsx: 'react-jsx',
        },
        files: ['node16-consumer.cts'],
      },
      null,
      2
    )}\n`
  )
  run(process.execPath, [TSRS, '--project', node16Config], { cwd: consumerDir })

  // Bundler resolution is the mode Vite, Next.js and React Router consumers
  // type-check with: it reads `exports` through the `import` condition without
  // NodeNext's file-extension rules.
  writeFileSync(
    join(consumerDir, 'bundler-resolution.ts'),
    `import {
  type ComponentManifestArtifact,
  generateComponentManifest,
} from '@weaverse/schema/manifest'

let artifact: Promise<ComponentManifestArtifact> = generateComponentManifest(
  [{ schema: { type: 'hero', title: 'Hero' } }],
  { source: { name: 'bundler-consumer', revision: 'abc123' } }
)
void artifact
`
  )
  let bundlerResolutionConfig = join(
    consumerDir,
    'tsconfig.bundler-resolution.json'
  )
  writeFileSync(
    bundlerResolutionConfig,
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
        },
        files: ['bundler-resolution.ts'],
      },
      null,
      2
    )}\n`
  )
  run(process.execPath, [TSRS, '--project', bundlerResolutionConfig], {
    cwd: consumerDir,
  })

  // Hydrogen apps type their loader context by merging their app context into
  // React Router's `AppLoadContext` and `RouterContextProvider` (as Pilot's
  // env.d.ts does). `RouteLoaderArgs` must carry
  // those members; a context typed as `{ [key: string]: unknown }` turns
  // `context.env` into `unknown` and breaks every augmented consumer. Its own
  // program, because the augmentation is global.
  writeFileSync(
    join(consumerDir, 'augmented-context.ts'),
    `import type { LoaderFunction } from 'react-router'
import type { RouteLoaderArgs } from '@weaverse/hydrogen/react-router'

interface AppContext {
  env: { PUBLIC_STORE_DOMAIN: string }
}
declare module 'react-router' {
  interface AppLoadContext extends AppContext {}
  interface RouterContextProvider extends AppContext {}
}

export async function loader({ context }: RouteLoaderArgs) {
  let domain: string = context.env.PUBLIC_STORE_DOMAIN
  // @ts-expect-error Undeclared members stay errors, not \`any\`.
  void context.notDeclared.anything
  return { domain, load: context.weaverse.loadPage }
}
export let routeLoader: LoaderFunction = loader
`
  )
  let augmentedContextConfig = join(consumerDir, 'tsconfig.augmented.json')
  writeFileSync(
    augmentedContextConfig,
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: [],
        },
        files: ['augmented-context.ts'],
      },
      null,
      2
    )}\n`
  )
  run(process.execPath, [TSRS, '--project', augmentedContextConfig], {
    cwd: consumerDir,
  })

  writeFileSync(
    join(consumerDir, 'declaration-check.ts'),
    `import * as core from '@weaverse/core'
import * as react from '@weaverse/react'
import * as schema from '@weaverse/schema'
import * as schemaManifest from '@weaverse/schema/manifest'
import * as experiments from '@weaverse/experiments'
import * as experimentReact from '@weaverse/experiments/react'
import * as experimentServer from '@weaverse/experiments/server'

void [
  core,
  react,
  schema,
  schemaManifest,
  experiments,
  experimentReact,
  experimentServer,
]
`
  )
  let declarationConfig = join(consumerDir, 'tsconfig.declarations.json')
  writeFileSync(
    declarationConfig,
    `${JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          jsx: 'react-jsx',
        },
        files: ['declaration-check.ts'],
      },
      null,
      2
    )}\n`
  )
  run(process.execPath, [TSRS, '--project', declarationConfig], {
    cwd: consumerDir,
  })

  console.log(
    `Verified ${publishedPackages.length} packed packages and ${typeEntrypoints.length} TypeScript entrypoints`
  )
} finally {
  rmSync(scratchDir, { recursive: true, force: true })
}
