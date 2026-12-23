import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test'
import {mkdtemp, mkdir, rm, chmod} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SESSION_BANNER} from './credentials-file'

let home: string

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'aws-auth-test-'))
  await mkdir(join(home, '.aws'))
  await mkdir(join(home, 'bin'))
  await Bun.write(
    join(home, '.aws', 'credentials'),
    [
      '[sandbox]',
      'role_arn = arn:aws:iam::342327770208:role/dev',
      '[prod]',
      'role_arn = arn:aws:iam::542356736547:role/dev',
      '[break-glass]',
      'role_arn = arn:aws:iam::542356736547:role/admin',
      '[111111111111]',
      'role_arn = arn:aws:iam::542356736547:role/numeric',
      '[staging-role]',
      'role_arn = arn:aws:iam::777777777777:role/dev',
      'source_profile = base',
      'mfa_serial = arn:aws:iam::210987654321:mfa/me',
      'duration_seconds = 14400',
      'region = us-east-1',
      'output = json',
      'team = platform',
      's3 =',
      '  max_concurrent_requests = 20',
      '  multipart_threshold = 64MB',
      '[staging-role-session]',
      'aws_access_key_id = ASIAEXAMPLE',
    ].join('\n'),
  )
  // Default fake aws: every call fails as if nothing were configured
  await Bun.write(
    join(home, 'bin', 'aws'),
    '#!/bin/sh\necho "$@" >> "$HOME/aws-calls.log"\nexit 1\n',
  )
  await chmod(join(home, 'bin', 'aws'), 0o755)
})

afterAll(async () => {
  await rm(home, {recursive: true, force: true})
})

async function run(...args: string[]) {
  return runWithEnv({}, ...args)
}

async function runWithEnv(extraEnv: Record<string, string>, ...args: string[]) {
  const proc = Bun.spawn(
    [process.execPath, join(import.meta.dir, 'main.ts'), ...args],
    {
      env: {...process.env, HOME: home, PATH: join(home, 'bin'), ...extraEnv},
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return {stdout, stderr, exitCode}
}

const exported = (profile: string) =>
  `export AWS_PROFILE=${profile}; unset AWS_DEFAULT_PROFILE\n`

describe('account ID CLI selection', () => {
  test('exports the matching profile', async () => {
    const result = await run('--profile', '342327770208')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(exported('sandbox'))
  })

  test('reports an unmatched account without exporting a profile', async () => {
    const result = await run('-p', '999999999999')
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(
      'No profiles found for AWS account 999999999999',
    )
  })

  test('lists ambiguous matches without a terminal and does not select a role', async () => {
    const result = await run('-p', '542356736547')
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('prod, break-glass, 111111111111')
    expect(result.stderr).not.toContain('sandbox')
    expect(result.stderr).not.toContain('setRawMode')
  })

  test('keeps explicit profile names working', async () => {
    const result = await run('-p', 'prod')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(exported('prod'))
  })

  test('forwards a manual MFA token to the resolved profile', async () => {
    const result = await run('123456', '-p', '342327770208')
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('Using manual token (bypassing 1Password)')
    expect(result.stderr).toContain('[sandbox] missing role_arn')
  })

  test('prefers an exact numeric profile name', async () => {
    const result = await run('-p', '111111111111')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(exported('111111111111'))
  })
})

describe('partial profile names', () => {
  test.each([
    {args: ['sandbox', '-f']},
    {args: ['sand', '-f']},
    {args: ['-p', 'sand', '-f']},
  ])('selects a single match without the picker: $args', async ({args}) => {
    const result = await run(...args)
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(exported('sandbox'))
    expect(result.stderr).not.toContain('Select a profile')
    expect(result.stderr).not.toContain('Using manual token')
  })

  test('an exact name only in ~/.aws/config beats a partial match', async () => {
    const config = join(home, 'only-config')
    await Bun.write(config, '[profile sand]\nregion = us-east-1\n')
    const result = await runWithEnv({AWS_CONFIG_FILE: config}, 'sand')
    expect(result.stdout).toBe(exported('sand'))
  })

  test('reports ambiguous and unknown names without exporting', async () => {
    const ambiguous = await run('s')
    expect(ambiguous.exitCode).toBe(1)
    expect(ambiguous.stdout).toBe('')
    expect(ambiguous.stderr).toContain('sandbox, break-glass, staging-role')

    const unknown = await run('zzz')
    expect(unknown.exitCode).toBe(1)
    expect(unknown.stdout).toBe('')
    expect(unknown.stderr).toContain('No profiles found for "zzz"')
  })
})

describe('multiple signed-in profiles', () => {
  const awsCalls = () => join(home, 'aws-calls.log')
  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000)

  beforeAll(async () => {
    await mkdir(join(home, '.aws', 'expiry'), {recursive: true})
    await Bun.write(
      join(home, '.aws', 'expiry', 'sandbox'),
      inMinutes(45).toISOString(),
    )
    await Bun.write(
      join(home, '.aws', 'expiry', 'prod'),
      inMinutes(-10).toISOString(),
    )
  })

  beforeEach(async () => {
    await rm(awsCalls(), {force: true})
  })

  test('switches to a profile with a valid session without calling aws', async () => {
    const result = await run('-p', 'sandbox')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(exported('sandbox-session'))
    expect(result.stderr).toContain('Reusing existing session')
    expect(await Bun.file(awsCalls()).exists()).toBe(false)
  })

  test('reads legacy expiry timestamps without an offset as UTC', async () => {
    const legacy = inMinutes(-30)
      .toISOString()
      .replace(/\.\d+Z$/, '')
    await Bun.write(join(home, '.aws', 'expiry', 'break-glass'), legacy)
    const result = await runWithEnv({TZ: 'America/Los_Angeles'}, '--list')
    const line = result.stderr
      .split('\n')
      .find((l) => l.includes('break-glass'))
    expect(line).toContain('expired')
    await rm(join(home, '.aws', 'expiry', 'break-glass'))
  })

  test('re-authenticates an expired session', async () => {
    const result = await run('-p', 'prod')
    expect(result.stderr).not.toContain('Reusing existing session')
    expect(await Bun.file(awsCalls()).text()).toContain('one_password_item')
  })

  test('--force re-authenticates a valid session', async () => {
    const result = await run('-p', 'sandbox', '--force')
    expect(result.stderr).not.toContain('Reusing existing session')
    expect(await Bun.file(awsCalls()).text()).toContain('one_password_item')
  })

  test('a manual token always re-authenticates', async () => {
    const result = await run('123456', '-p', 'sandbox')
    expect(result.stderr).toContain('Using manual token')
    expect(result.stderr).not.toContain('Reusing existing session')
  })

  test('--list shows each profile with its session status', async () => {
    const result = await runWithEnv({AWS_PROFILE: 'sandbox-session'}, '--list')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('')
    const lines = result.stderr.split('\n')
    expect(lines.find((l) => l.includes('sandbox'))).toMatch(/❯.*4\dm left/)
    expect(lines.find((l) => l.includes('prod '))).toContain('expired')
    expect(lines.find((l) => l.includes('break-glass'))).toContain('signed out')
  })
})

describe('--restore', () => {
  const awsCalls = () => join(home, 'aws-calls.log')
  const lastFile = () => join(home, '.aws', 'expiry', '.last')
  const inMinutes = (m: number) => new Date(Date.now() + m * 60_000)

  beforeAll(async () => {
    await mkdir(join(home, '.aws', 'expiry'), {recursive: true})
    await Bun.write(
      join(home, '.aws', 'expiry', 'sandbox'),
      inMinutes(45).toISOString(),
    )
    await Bun.write(
      join(home, '.aws', 'expiry', 'prod'),
      inMinutes(-10).toISOString(),
    )
  })

  beforeEach(async () => {
    await rm(lastFile(), {force: true})
  })

  test('sets the last selected profile while its session is valid', async () => {
    await run('-p', 'sandbox-session')
    expect(await Bun.file(lastFile()).text()).toBe('sandbox')

    await rm(awsCalls(), {force: true})
    const result = await run('--restore')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(exported('sandbox-session'))
    expect(result.stderr).toBe('')
    expect(await Bun.file(awsCalls()).exists()).toBe(false)
  })

  test('does nothing when the last profile has expired', async () => {
    await run('-p', 'prod')
    expect(await Bun.file(lastFile()).text()).toBe('prod')
    const result = await run('--restore')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('')
    expect(result.stderr).toBe('')
  })

  test('does nothing when no profile has been selected', async () => {
    const result = await run('--restore')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('')
  })

  test('--clear forgets the last profile', async () => {
    await run('-p', 'sandbox')
    await run('--clear')
    expect(await Bun.file(lastFile()).exists()).toBe(false)
    expect((await run('--restore')).stdout).toBe('')
  })

  test('ignores a remembered name that is unsafe to eval', async () => {
    await Bun.write(lastFile(), 'sandbox; rm -rf ~')
    const result = await run('--restore')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('')
  })
})

describe('signing in', () => {
  const awsCalls = () => join(home, 'aws-calls.log')
  const expiryFile = () => join(home, '.aws', 'expiry', 'staging-role')
  const fakeBin = () => join(home, 'bin-sts')
  const credentialsFile = () => join(home, '.aws', 'credentials')
  let originalCredentials = ''

  // A fake aws that answers `configure get` for staging-role and succeeds at
  // assume-role, plus a fake 1Password CLI, so the full sign-in path runs.
  beforeAll(async () => {
    await mkdir(fakeBin(), {recursive: true})
    await Bun.write(
      join(fakeBin(), 'aws'),
      [
        '#!/bin/sh',
        'echo "$@" >> "$HOME/aws-calls.log"',
        'if [ -n "$FAKE_AWS_PARSE_ERROR" ]; then',
        '  echo "aws: [ERROR]: Unable to parse config file: ~/.aws/credentials" >&2',
        '  exit 255',
        'fi',
        'case "$1 $2" in',
        '  "configure get")',
        '    case "$3 $5" in',
        '      "role_arn staging-role") echo arn:aws:iam::777777777777:role/dev ;;',
        '      "mfa_serial staging-role") echo arn:aws:iam::210987654321:mfa/me ;;',
        '      "source_profile staging-role") echo base ;;',
        '      "one_password_item staging-role") [ -n "$FAKE_OP_ITEM" ] && echo "$FAKE_OP_ITEM" || exit 1 ;;',
        '      "one_password_item base") [ -n "$FAKE_SOURCE_OP_ITEM" ] && echo "$FAKE_SOURCE_OP_ITEM" || exit 1 ;;',
        '      "op_item default") [ -n "$FAKE_DEFAULT_OP_ITEM" ] && echo "$FAKE_DEFAULT_OP_ITEM" || exit 1 ;;',
        '      *) exit 1 ;;',
        '    esac ;;',
        '  "sts assume-role")',
        '    [ -n "$FAKE_STS_ERROR" ] && echo "$FAKE_STS_ERROR" >&2 && exit 254',
        `    printf 'ASIANEW\\tSECRET\\tTOKEN\\t2099-01-01T00:00:00+00:00\\n' ;;`,
        '  *) exit 1 ;;',
        'esac',
      ].join('\n'),
    )
    await Bun.write(
      join(fakeBin(), 'op'),
      [
        '#!/bin/sh',
        'echo "op $@" >> "$HOME/aws-calls.log"',
        '[ "$1 $2" = "item get" ] && echo 654321 && exit 0',
        'exit 1',
      ].join('\n'),
    )
    await chmod(join(fakeBin(), 'aws'), 0o755)
    await chmod(join(fakeBin(), 'op'), 0o755)
  })

  beforeEach(async () => {
    await rm(awsCalls(), {force: true})
    await rm(expiryFile(), {force: true})
    originalCredentials = await Bun.file(credentialsFile()).text()
  })

  afterEach(async () => {
    await Bun.write(credentialsFile(), originalCredentials)
  })

  afterAll(async () => {
    await rm(expiryFile(), {force: true})
  })

  const runSts = (extraEnv: Record<string, string>, ...args: string[]) =>
    runWithEnv({PATH: fakeBin(), ...extraEnv}, ...args)

  test('reads role config from [name] and writes [name-session] at the bottom', async () => {
    const result = await runSts({}, '123456', '-p', 'staging-role')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(exported('staging-role-session'))
    const calls = await Bun.file(awsCalls()).text()
    expect(calls).toContain('configure get role_arn --profile staging-role\n')
    expect(calls).not.toContain('configure set')

    const written = await Bun.file(credentialsFile()).text()
    const [userPart] = originalCredentials.split('[staging-role-session]')
    expect(written).toBe(
      [
        userPart.trimEnd(),
        '',
        '',
        '',
        ...SESSION_BANNER,
        '[staging-role-session]',
        'aws_access_key_id = ASIANEW',
        'aws_secret_access_key = SECRET',
        'aws_session_token = TOKEN',
        'region = us-east-1',
        'output = json',
        'team = platform',
        's3 =',
        '  max_concurrent_requests = 20',
        '  multipart_threshold = 64MB',
        '',
      ].join('\n'),
    )
    expect(await Bun.file(expiryFile()).exists()).toBe(true)
  })

  test('copies every property except role and credential settings', async () => {
    await runSts({}, '123456', '-p', 'staging-role')
    const written = await Bun.file(credentialsFile()).text()
    const session = written.slice(written.indexOf('[staging-role-session]'))
    for (const key of [
      'role_arn',
      'source_profile',
      'mfa_serial',
      'duration_seconds',
    ]) {
      expect(session).not.toContain(key)
    }
    expect(session).toContain('team = platform')
    // Nested settings stay under their parent, not flattened to top level
    expect(session).not.toMatch(/^max_concurrent_requests/m)
  })

  test('fetches the MFA code using one_password_item', async () => {
    const result = await runSts(
      {FAKE_OP_ITEM: 'Work MFA'},
      '-p',
      'staging-role',
    )
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('item: Work MFA, config: [staging-role]')
    const calls = await Bun.file(awsCalls()).text()
    expect(calls).toContain('op item get Work MFA --otp')
    expect(calls).toContain('--token-code 654321')
  })

  test('still accepts op_item, including from [default]', async () => {
    const result = await runSts(
      {FAKE_DEFAULT_OP_ITEM: 'Shared MFA'},
      '-p',
      'staging-role',
    )
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('item: Shared MFA, config: [default]')
  })

  test('inherits one_password_item from source_profile before [default]', async () => {
    const result = await runSts(
      {FAKE_SOURCE_OP_ITEM: 'User MFA', FAKE_DEFAULT_OP_ITEM: 'Shared MFA'},
      '-p',
      'staging-role',
    )
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toContain('item: User MFA, config: [base]')
  })

  test("the role profile's own one_password_item beats source_profile's", async () => {
    const result = await runSts(
      {FAKE_OP_ITEM: 'Work MFA', FAKE_SOURCE_OP_ITEM: 'User MFA'},
      '-p',
      'staging-role',
    )
    expect(result.stderr).toContain('item: Work MFA, config: [staging-role]')
  })

  test('accepts the -session name and reuses a valid session', async () => {
    await Bun.write(
      expiryFile(),
      new Date(Date.now() + 45 * 60_000).toISOString(),
    )
    const result = await runSts({}, '-p', 'staging-role-session')
    expect(result.stdout).toBe(exported('staging-role-session'))
    expect(result.stderr).toContain('Reusing existing session')
  })

  test('formats an assume-role failure', async () => {
    const result = await runSts(
      {
        FAKE_STS_ERROR:
          'aws: [ERROR]: An error occurred (AccessDenied) when calling the AssumeRole operation: Bad MFA code',
      },
      'staging',
      '123456',
    )
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toEndWith(
      "  ✖  Couldn't assume role for [staging-role]\n     AccessDenied: Bad MFA code\n",
    )
  })

  test('selects profiles by account ID', async () => {
    const result = await runSts({}, '123456', '-p', '777777777777')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(exported('staging-role-session'))
  })

  test('--list shows the role profile, not the generated -session section', async () => {
    const result = await runWithEnv(
      {AWS_PROFILE: 'staging-role-session'},
      '--list',
    )
    const lines = result.stderr.split('\n')
    expect(lines.find((l) => l.includes('staging-role'))).toMatch(
      /❯ staging-role /,
    )
    expect(result.stderr).not.toContain('staging-role-session')
  })

  test('without a 1Password item or a session, exports the role profile itself', async () => {
    const result = await runSts({}, '-p', 'staging-role')
    expect(result.stderr).toContain(
      'No one_password_item / op_item found in [staging-role], [base], [default]',
    )
    expect(result.stderr).not.toContain('no token')
    expect(result.stdout).toBe(exported('staging-role'))
  })

  test('surfaces AWS CLI config errors instead of treating values as unset', async () => {
    const result = await runSts(
      {FAKE_AWS_PARSE_ERROR: '1'},
      '-p',
      'staging-role',
    )
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('Unable to parse config file')
    expect(result.stderr).not.toContain('skipping MFA')
  })
})

describe('invalid ~/.aws files', () => {
  let badHome: string

  beforeAll(async () => {
    badHome = await mkdtemp(join(tmpdir(), 'aws-auth-bad-'))
    await mkdir(join(badHome, '.aws', 'expiry'), {recursive: true})
    await Bun.write(
      join(badHome, '.aws', 'credentials'),
      [
        '[staging]',
        'role_arn = arn:aws:iam::123456789012:role/dev',
        '[staging]',
        'aws_access_key_id = ASIAOLD',
      ].join('\n'),
    )
    // A valid session, so -p would normally switch without calling aws
    await Bun.write(
      join(badHome, '.aws', 'expiry', 'staging'),
      new Date(Date.now() + 45 * 60_000).toISOString(),
    )
  })

  afterAll(async () => {
    await rm(badHome, {recursive: true, force: true})
  })

  const runBad = (...args: string[]) => runWithEnv({HOME: badHome}, ...args)

  test('--list stops with a clear message', async () => {
    const result = await runBad('--list')
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(
      "~/.aws/credentials is invalid, so the AWS CLI can't read it",
    )
    expect(result.stderr).toContain(
      'line 3: [staging] appears more than once (first on line 1)',
    )
    expect(result.stderr).toContain('Fix the file, then run aws-auth again.')
  })

  test('does not switch to a profile, even one with a valid session', async () => {
    const result = await runBad('-p', 'staging')
    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).not.toContain('Reusing existing session')
  })

  test('--clear still works, since it does not read the files', async () => {
    const result = await runBad('--clear')
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('unset AWS_PROFILE')
  })
})
