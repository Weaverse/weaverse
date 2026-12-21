import { EventEmitter } from 'node:events'
import os from 'node:os'
import path from 'node:path'
import fs from 'fs-extra'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installDependenciesAndRun } from '../src/utils/install.js'

const spawnMock = vi.hoisted(() => vi.fn())

vi.mock('cross-spawn', () => ({ default: spawnMock }))

const NPM_CI_FAILED = /npm ci --legacy-peer-deps exited with code 1/
const LOCK_DRIFT_OUTPUT = 'npm error code EUSAGE'

let hydrogen = {
  name: 'aspen',
  framework: 'hydrogen',
  packageManager: 'npm',
  devPort: 3456,
}

/**
 * A child process that writes `output` to stderr, then exits with `code`.
 * @param {number} code - Exit code
 * @param {string} [output] - stderr text
 */
let fakeChild = (code, output = '') => {
  let child = new EventEmitter()
  child.stdout = new EventEmitter()
  child.stderr = new EventEmitter()
  setImmediate(() => {
    if (output) {
      child.stderr.emit('data', Buffer.from(output))
    }
    child.emit('close', code)
  })
  return child
}

describe('installDependenciesAndRun', () => {
  let projectDir

  beforeEach(async () => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockReturnValue(undefined)
    vi.spyOn(console, 'error').mockReturnValue(undefined)
    projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'weaverse-cli-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.remove(projectDir)
  })

  it('should_keep_package_lock_when_lockfile_exists', async () => {
    // Arrange
    await fs.writeJson(path.join(projectDir, 'package-lock.json'), {})
    spawnMock.mockImplementation(() => fakeChild(0))

    // Act
    await installDependenciesAndRun(projectDir, 'aspen', hydrogen)

    // Assert
    expect(
      await fs.pathExists(path.join(projectDir, 'package-lock.json'))
    ).toBe(true)
  })

  it('should_run_npm_ci_when_lockfile_exists', async () => {
    // Arrange
    await fs.writeJson(path.join(projectDir, 'package-lock.json'), {})
    spawnMock.mockImplementation(() => fakeChild(0))

    // Act
    await installDependenciesAndRun(projectDir, 'aspen', hydrogen)

    // Assert
    expect(
      spawnMock.mock.calls.map(([command, args]) => [command, args])
    ).toEqual([['npm', ['ci', '--legacy-peer-deps']]])
  })

  it('should_fail_without_falling_back_to_npm_install_when_npm_ci_fails', async () => {
    // Arrange
    await fs.writeJson(path.join(projectDir, 'package-lock.json'), {})
    spawnMock.mockImplementation(() => fakeChild(1, LOCK_DRIFT_OUTPUT))

    // Act
    let install = installDependenciesAndRun(projectDir, 'aspen', hydrogen)

    // Assert
    await expect(install).rejects.toThrow(NPM_CI_FAILED)
    expect(spawnMock).toHaveBeenCalledTimes(1)
  })

  it('should_print_npm_output_when_install_fails', async () => {
    // Arrange
    await fs.writeJson(path.join(projectDir, 'package-lock.json'), {})
    spawnMock.mockImplementation(() => fakeChild(1, LOCK_DRIFT_OUTPUT))

    // Act
    await installDependenciesAndRun(projectDir, 'aspen', hydrogen).catch(
      (error) => error
    )

    // Assert
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining(LOCK_DRIFT_OUTPUT)
    )
  })

  it('should_run_npm_install_when_no_lockfile', async () => {
    // Arrange
    spawnMock.mockImplementation(() => fakeChild(0))

    // Act
    await installDependenciesAndRun(projectDir, 'aurora', hydrogen)

    // Assert
    expect(
      spawnMock.mock.calls.map(([command, args]) => [command, args])
    ).toEqual([['npm', ['install', '--legacy-peer-deps']]])
  })
})
