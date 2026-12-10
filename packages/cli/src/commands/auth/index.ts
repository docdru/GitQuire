import { Command } from 'commander';
import type { Logger as PinoLoggerInstance } from 'pino';
import { createTokenStore } from '../../auth/token-store.ts';
import { gitCredentialCommand } from './git-credential.ts';
import { loginCommand } from './login.ts';
import { reposCommand } from './repos.ts';
import { signoutCommand } from './signout.ts';
import { statusCommand } from './status.ts';

export function authCommand(getLog?: () => PinoLoggerInstance | undefined): Command {
  const cmd = new Command('auth');
  cmd.description('Git host authentication management');

  const getTokenStore = () => createTokenStore();

  cmd.addCommand(loginCommand(getTokenStore));
  cmd.addCommand(statusCommand(getTokenStore));
  cmd.addCommand(reposCommand(getTokenStore));
  cmd.addCommand(signoutCommand());
  cmd.addCommand(gitCredentialCommand(getTokenStore, getLog));

  return cmd;
}
