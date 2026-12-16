import { describe, expect, it } from 'vitest'
import { isInstallerAsset } from './upload-polar.ts'

describe('isInstallerAsset', () => {
  it('accepts package installers only', () => {
    expect(isInstallerAsset('release-assets/dmg/Kilt_0.1.1_aarch64.dmg')).toBe(true)
    expect(isInstallerAsset('nsis/Kilt_0.1.1_x64-setup.exe')).toBe(true)
    expect(isInstallerAsset('msi/Kilt_0.1.1_x64_en-US.msi')).toBe(true)
    expect(isInstallerAsset('deb/Kilt_0.1.1_amd64.deb')).toBe(true)
    expect(isInstallerAsset('rpm/Kilt-0.1.1-1.x86_64.rpm')).toBe(true)
    expect(isInstallerAsset('appimage/Kilt_0.1.1_amd64.AppImage')).toBe(true)
  })

  it('rejects unpacked bundle internals', () => {
    expect(isInstallerAsset('macos/Kilt.app/Contents/MacOS/app')).toBe(false)
    expect(isInstallerAsset('appimage/Kilt.AppDir/usr/lib/libpng16.so.16')).toBe(false)
    expect(isInstallerAsset('deb/Kilt_0.1.1_amd64/control/control')).toBe(false)
    expect(isInstallerAsset('dmg/bundle_dmg.sh')).toBe(false)
  })
})
