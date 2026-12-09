/** First-launch adoption of the pre-rename DeepSeek Harness installation. */

import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Product name of installations that predate the MyDearFish rename. */
export const LEGACY_PRODUCT_NAME = 'DeepSeek Harness'

const ADOPTED_MARKER = '.adopted-from-deepseek-harness.json'

/** Device-local files worth keeping; caches and logs stay behind. */
const USER_DATA_ITEMS = ['desktop', 'keybindings.json', 'update-journal', 'background-close-confirmed']

/**
 * Copy the legacy Electron userData once so desktop settings and keybindings survive the rename.
 * Existing files in the new directory win; a marker prevents resurrecting later deletions.
 * @param currentUserData - Electron userData directory for MyDearFish.
 * @param legacyUserData - The pre-rename DeepSeek Harness userData directory.
 * @returns whether anything was copied.
 */
export function adoptLegacyUserData(currentUserData: string, legacyUserData: string): boolean {
  if (currentUserData === legacyUserData || !existsSync(legacyUserData)) return false
  if (existsSync(join(currentUserData, ADOPTED_MARKER))) return false
  let copied = false
  try {
    mkdirSync(currentUserData, { recursive: true })
    for (const item of USER_DATA_ITEMS) {
      const source = join(legacyUserData, item)
      if (!existsSync(source)) continue
      cpSync(source, join(currentUserData, item), { recursive: true, force: false, errorOnExist: false })
      copied = true
    }
    writeFileSync(join(currentUserData, ADOPTED_MARKER), JSON.stringify({ from: legacyUserData, at: Date.now() }) + '\n')
    return copied
  } catch (error) {
    console.warn('desktop: legacy user data adoption failed', { from: legacyUserData, error })
    return false
  }
}

/**
 * Move the legacy Harness home beside the new installation so the fish keeps its sessions,
 * memory, and configuration after the product rename. Same-volume installs rename instantly;
 * a cross-volume fallback copies and leaves the legacy directory as a backup.
 * @param currentHome - Harness home for MyDearFish (`<install>/data`).
 * @param legacyHome - Pre-rename Harness home (`<legacy install>/data`).
 * @returns whether the legacy home was adopted.
 */
export function adoptLegacyFishHome(currentHome: string, legacyHome: string): boolean {
  if (existsSync(currentHome) || !existsSync(legacyHome)) return false
  try {
    mkdirSync(join(currentHome, '..'), { recursive: true })
    renameSync(legacyHome, currentHome)
    return true
  } catch {
    try {
      cpSync(legacyHome, currentHome, { recursive: true, force: false, errorOnExist: false })
      return true
    } catch (error) {
      try { rmSync(currentHome, { recursive: true, force: true }) } catch {}
      console.warn('desktop: legacy fish home adoption failed', { from: legacyHome, error })
      return false
    }
  }
}
