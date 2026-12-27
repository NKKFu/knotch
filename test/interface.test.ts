import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { shortWindow, windowLabel } from '../src/shared/format'
import { acceleratorOf, HOTKEYS } from '../src/shared/hotkey'
import { translate } from '../src/shared/locale'

const source = join(import.meta.dirname, '../src')
const read = (folder: string) => readdirSync(join(source, folder), { recursive: true, encoding: 'utf8' }).filter(f => /\.tsx?$/.test(f)).map(f => [join(folder, f), readFileSync(join(source, folder, f), 'utf8')] as const)

describe('recording a shortcut', () => {
  const keys = (code: string, held = '', mac = true) => acceleratorOf({ code, metaKey: held.includes('m'), ctrlKey: held.includes('c'), altKey: held.includes('a'), shiftKey: held.includes('s') }, mac)
  it('never takes a letter alone from the other apps, the F included', () => {
    for (const code of ['KeyF', 'KeyA', 'Digit1', 'Space', 'Tab']) { expect(keys(code)).toBeNull(); expect(keys(code, 's')).toBeNull() }
  })
  it('takes function keys alone and any key with a modifier', () => {
    expect([keys('F5'), keys('F12', 's'), keys('KeyF', 'ms'), keys('KeyF', 'm', false), keys('ArrowUp', 'ca'), keys('Digit1', 'a')]).toEqual(['F5', 'Shift+F12', 'Command+Shift+F', 'Super+F', 'Control+Alt+Up', 'Alt+1'])
    expect([keys('MetaLeft', 'm'), keys('ShiftLeft', 's'), keys('Backquote', 'm')]).toEqual([null, null, null])
  })
})

it('names the windows of the limits, also those reported a minute short', () => {
  expect([299, 300, 60, 1440, 4320, 10079, 10080, 43200, 0].map(windowLabel)).toEqual(['5 hours', '5 hours', '1 hour', '1 day', '3 days', 'Weekly', 'Weekly', '30 days', '1 hour'])
  expect(['5 hours', '1 hour', '30 days', 'Weekly', 'monthly'].map(shortWindow)).toEqual(['5 h', '1 h', '30 d', '7 d', 'monthly'])
})

describe('Brazilian Portuguese', () => {
  const t = (label: string) => translate('pt-BR', label)
  it('covers texts with a name or a number inside', () => {
    expect(['Permission for Terminal', 'Permission for an action', '2.5K tokens today', '5 hours', '1 day', 'Weekly', 'Needs your permission'].map(t))
      .toEqual(['Permissão para Terminal', 'Permissão para uma ação', '2.5K tokens hoje', '5 horas', '1 dia', 'Semanal', 'Precisa da sua permissão'])
    expect(t('Fix the login')).toBe('Fix the login')
    expect(translate('en', 'Permission for Terminal')).toBe('Permission for Terminal')
  })
  it('has every text written in the interface', () => {
    const quoted = `(?:"([^"\\n]+)"|'((?:[^'\\\\\\n]|\\\\.)+)')`
    const places = [`\\bt\\(${quoted}\\)`, `\\btext\\(${quoted}\\)`, `\\btranslate\\([^,()]+(?:\\.[^,()]+)*, ${quoted}\\)`, `\\b(?:label|note|title)=${quoted}`, `(?:reason|message): ${quoted}`]
    // The same in both, or read by the tool instead of a person.
    const same = new Set(['CPU', 'GPU', 'Volume', 'Terminal', 'Natural', 'Timer', 'Denied by the user in Knotch.'])
    const missing = [...read('renderer'), ...read('main')].flatMap(([file, code]) => places.flatMap(place => [...code.matchAll(new RegExp(place, 'g'))].map(m => (m[1] ?? m[2])!.replace(/\\(.)/g, '$1'))
      .filter(label => /^[A-Z]|^[a-z]+ /.test(label) && !same.has(label) && t(label) === label).map(label => `${file}: ${label}`)))
    expect(missing).toEqual([])
  })
})

it('restores every setting of a group that offers its defaults', () => {
  const [, code] = read('renderer').find(([file]) => file.endsWith('settings.tsx'))!
  const groups = [...code.replace('...HOTKEYS', HOTKEYS.map(k => `'${k}'`).join()).matchAll(/<Group title="([^"]+)" keys=\{\[([^\]]*)\]\}>([\s\S]*?)<\/Group>/g)]
  expect(groups.length).toBeGreaterThan(8)
  for (const [, title, keys, inside] of groups) for (const [, k] of inside!.matchAll(/\bk="(\w+)"/g)) expect(keys, title).toContain(`'${k}'`)
})
