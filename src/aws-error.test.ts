import {expect, test} from 'bun:test'
import {awsErrorLines, indentAndWrap} from './aws-error'

test('splits validation errors onto their own lines', () => {
  expect(
    awsErrorLines(
      "\naws: [ERROR]: An error occurred (ValidationError) when calling the AssumeRole operation: 2 validation errors detected: Value 'x' at 'tokenCode' failed: one; Value 'x' at 'tokenCode' failed: two\n",
    ),
  ).toEqual([
    'ValidationError:',
    "- Value 'x' at 'tokenCode' failed: one",
    "- Value 'x' at 'tokenCode' failed: two",
  ])
})

test('shortens a plain error and keeps unrecognized text', () => {
  expect(
    awsErrorLines(
      'An error occurred (AccessDenied) when calling the AssumeRole operation: Bad code',
    ),
  ).toEqual(['AccessDenied: Bad code'])
  expect(awsErrorLines('Could not connect')).toEqual(['Could not connect'])
})

test('wraps with a hanging indent', () => {
  expect(indentAndWrap(['- aaaa bbbb cccc dddd eeee'], '  ', 22)).toBe(
    '  - aaaa bbbb cccc\n    dddd eeee',
  )
})
