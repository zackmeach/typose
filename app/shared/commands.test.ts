import { expect, it } from 'vitest'
import { COMMANDS, MENUS } from './commands'

it('puts every command but Browse… in exactly one menu, and nothing that is not a command', () => {
  const listed = MENUS.flatMap(menu => menu.sections.flat())
  expect(listed.toSorted()).toEqual(COMMANDS.map(command => command.id).filter(id => id !== 'browse').toSorted())
  expect(MENUS.map(menu => menu.title)).toEqual(['File', 'Edit', 'View', 'Help'])
  expect(MENUS.every(menu => menu.sections.every(section => section.length))).toBe(true)
})
