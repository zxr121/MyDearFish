import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { adoptLegacyFishHome, adoptLegacyUserData } from '../src/legacy-home.ts'

const roots: string[] = []

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-legacy-home-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('legacy home adoption', () => {
  it('moves the legacy fish home beside the new installation', () => {
    const root = tempRoot()
    const legacy = join(root, 'DeepSeek Harness', 'data')
    mkdirSync(join(legacy, 'profiles'), { recursive: true })
    writeFileSync(join(legacy, 'fish-mind.json'), 'old-fish')
    const current = join(root, 'MyDearFish', 'data')
    mkdirSync(join(root, 'MyDearFish'), { recursive: true })

    expect(adoptLegacyFishHome(current, legacy)).toBe(true)
    expect(readFileSync(join(current, 'fish-mind.json'), 'utf8')).toBe('old-fish')
    expect(existsSync(legacy)).toBe(false)
  })

  it('keeps an existing new fish home untouched', () => {
    const root = tempRoot()
    const legacy = join(root, 'DeepSeek Harness', 'data')
    mkdirSync(legacy, { recursive: true })
    writeFileSync(join(legacy, 'old.txt'), 'old')
    const current = join(root, 'MyDearFish', 'data')
    mkdirSync(current, { recursive: true })
    writeFileSync(join(current, 'new.txt'), 'new')

    expect(adoptLegacyFishHome(current, legacy)).toBe(false)
    expect(existsSync(join(current, 'new.txt'))).toBe(true)
    expect(existsSync(join(current, 'old.txt'))).toBe(false)
    expect(existsSync(legacy)).toBe(true)
  })

  it('copies legacy user data once without overwriting newer files', () => {
    const root = tempRoot()
    const legacy = join(root, 'DeepSeek Harness')
    mkdirSync(join(legacy, 'desktop'), { recursive: true })
    writeFileSync(join(legacy, 'desktop', 'settings.json'), '{"old":true}')
    writeFileSync(join(legacy, 'keybindings.json'), 'old-keys')
    const current = join(root, 'MyDearFish')
    mkdirSync(current, { recursive: true })
    writeFileSync(join(current, 'keybindings.json'), 'new-keys')

    expect(adoptLegacyUserData(current, legacy)).toBe(true)
    expect(readFileSync(join(current, 'desktop', 'settings.json'), 'utf8')).toBe('{"old":true}')
    expect(readFileSync(join(current, 'keybindings.json'), 'utf8')).toBe('new-keys')
    expect(existsSync(join(current, '.adopted-from-deepseek-harness.json'))).toBe(true)
    expect(adoptLegacyUserData(current, legacy)).toBe(false)
  })

  it('does nothing when the legacy directories are absent', () => {
    const root = tempRoot()
    expect(adoptLegacyFishHome(join(root, 'MyDearFish', 'data'), join(root, 'missing', 'data'))).toBe(false)
    expect(adoptLegacyUserData(join(root, 'MyDearFish'), join(root, 'missing'))).toBe(false)
  })
})
