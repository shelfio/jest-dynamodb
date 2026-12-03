import {spawn} from 'child_process';
import {once} from 'events';
import {existsSync} from 'fs';
import {mkdir} from 'fs/promises';
import {tmpdir} from 'os';
import {join} from 'path';
import {extract} from 'tar';
import type {ChildProcess} from 'child_process';
import type {DynamoDbLocalArg, InstallerConfig} from '../types';

const debug = require('debug')('jest-dynamodb');

const JAR_NAME = 'DynamoDBLocal.jar';
const DEFAULT_INSTALL_PATH = join(tmpdir(), 'dynamodb-local');
const DEFAULT_DOWNLOAD_URL =
  'https://s3-us-west-2.amazonaws.com/dynamodb-local/dynamodb_local_latest.tar.gz';

export async function launchDynamoDbLocal(
  port: number,
  options: DynamoDbLocalArg[],
  installerConfig: InstallerConfig = {}
): Promise<ChildProcess> {
  const installPath = installerConfig.installPath || DEFAULT_INSTALL_PATH;
  const downloadUrl = installerConfig.downloadUrl || DEFAULT_DOWNLOAD_URL;

  await installDynamoDbLocal(installPath, downloadUrl);

  const args = [
    '-Xrs',
    '-Djava.library.path=./DynamoDBLocal_lib',
    '-jar',
    JAR_NAME,
    '-port',
    String(port),
    // A JS config can set one string or null, as dynamodb-local permitted
    ...([] as DynamoDbLocalArg[]).concat(options ?? []),
    '-inMemory',
  ];

  const child = spawn('java', args, {
    cwd: installPath,
    env: process.env,
    stdio: ['ignore', 'ignore', 'inherit'],
  });

  // Rejects with the spawn error, for example ENOENT when Java is not installed
  await once(child, 'spawn');

  process.on('exit', () => {
    child.kill();
  });

  debug(`DynamoDB Local (${child.pid}) started via java ${args.join(' ')} from ${installPath}`);

  return child;
}

export function stopDynamoDbLocal(child: ChildProcess) {
  if (child.pid) {
    debug('stop DynamoDB Local');
    child.kill();
  }
}

async function installDynamoDbLocal(installPath: string, downloadUrl: string) {
  debug(`check for DynamoDB Local in ${installPath}`);

  if (existsSync(join(installPath, JAR_NAME))) {
    return;
  }

  debug('DynamoDB Local is not installed, install it');
  await mkdir(installPath, {recursive: true});

  if (existsSync(downloadUrl)) {
    debug(`install DynamoDB Local from the local file ${downloadUrl}`);
    await extract({file: downloadUrl, cwd: installPath});

    return;
  }

  debug(`download DynamoDB Local from ${downloadUrl}`);
  const response = await fetch(downloadUrl);

  if (response.status !== 200 || !response.body) {
    throw new Error(`Cannot download DynamoDB Local from ${downloadUrl}: ${response.status}`);
  }

  await extract({input: response.body, cwd: installPath});
}
