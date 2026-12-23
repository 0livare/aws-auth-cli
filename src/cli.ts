import {parseArgs} from 'util'
import {printError} from './helpers'

export function parseCliArgs() {
  let args
  try {
    args = parseArgs({
      args: process.argv.slice(2),
      options: {
        profile: {type: 'string', short: 'p'},
        clear: {type: 'boolean'},
        restore: {type: 'boolean'},
        force: {type: 'boolean', short: 'f'},
        list: {type: 'boolean', short: 'l'},
        help: {type: 'boolean', short: 'h'},
        version: {type: 'boolean', short: 'v'},
      },
      strict: true,
      allowPositionals: true,
    })
  } catch (e: any) {
    printError(e.message)
    process.exit(1)
  }

  try {
    return {
      values: args.values,
      ...parsePositionals(args.positionals, args.values.profile),
    }
  } catch (e: any) {
    printError(`  ✖  ${e.message}`)
    process.exit(1)
  }
}

/**
 * Positionals are an MFA token and/or a profile, in either order. A token is
 * always exactly 6 digits, so anything else is a profile.
 */
export function parsePositionals(
  positionals: string[],
  profileFlag?: string,
): {token?: string; profile?: string} {
  let token: string | undefined
  let profile = profileFlag

  for (const arg of positionals) {
    if (/^\d{6}$/.test(arg)) {
      if (token) throw new Error('Only one MFA token can be given')
      token = arg
    } else if (/^\d+$/.test(arg) && arg.length !== 12) {
      throw new Error(
        `"${arg}" is not an MFA token (6 digits) or an AWS account ID (12 digits)`,
      )
    } else {
      if (profile) {
        throw new Error(
          `Only one profile can be given, got "${profile}" and "${arg}"`,
        )
      }
      profile = arg
    }
  }

  return {token, profile}
}
