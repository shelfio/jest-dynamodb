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
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = [301, 302, 303, 307, 308];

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
    debug('install DynamoDB Local from a local file');
    await extract({file: downloadUrl, cwd: installPath});

    return;
  }

  const {url, auth} = parseDownloadUrl(downloadUrl);
  const archive = await fetchArchive(url, auth);

  await extract({input: archive, cwd: installPath});
}

type Auth = {origin: string; authorization?: string};

// Do not put downloadUrl into errors or logs: it can be a signed URL or contain credentials
function parseDownloadUrl(downloadUrl: string): {url: URL; auth: Auth} {
  if (!URL.canParse(downloadUrl)) {
    throw new Error('Cannot download DynamoDB Local: downloadUrl is not a file or a valid URL');
  }

  const url = new URL(downloadUrl);

  if (url.protocol !== 'https:') {
    throw new Error('Cannot download DynamoDB Local: downloadUrl does not use HTTPS');
  }

  return {
    url: withoutCredentials(url),
    auth: {origin: url.origin, authorization: getBasicAuthorization(url)},
  };
}

async function fetchArchive(
  url: URL,
  auth: Auth,
  redirectCount = 0
): Promise<ReadableStream<Uint8Array>> {
  debug(`download DynamoDB Local from ${url.host}`);

  // Send the credentials of downloadUrl only to its origin
  const authorization = url.origin === auth.origin ? auth.authorization : undefined;
  const {status, headers, body} = await fetch(url.href, {
    headers: authorization ? {authorization} : {},
    redirect: 'manual',
  });
  const location = headers.get('location');
  const isRedirect = REDIRECT_STATUSES.includes(status) && location !== null;

  if (isRedirect) {
    await body?.cancel();

    return fetchArchive(getRedirectUrl(location, url, redirectCount), auth, redirectCount + 1);
  }

  const isUnexpectedStatus = status !== 200;

  if (isUnexpectedStatus || !body) {
    throw new Error(`Cannot download DynamoDB Local: HTTP ${status}`);
  }

  return body;
}

function getRedirectUrl(location: string, url: URL, redirectCount: number) {
  if (redirectCount >= MAX_REDIRECTS) {
    throw new Error('Cannot download DynamoDB Local: too many redirects');
  }

  if (!URL.canParse(location, url)) {
    throw new Error('Cannot download DynamoDB Local: a redirect has an invalid location');
  }

  const redirectUrl = new URL(location, url);

  if (redirectUrl.protocol !== 'https:') {
    throw new Error(
      'Cannot download DynamoDB Local: a redirect goes to a URL that does not use HTTPS'
    );
  }

  return withoutCredentials(redirectUrl);
}

// fetch() rejects a URL with credentials, https.get() sent them as Basic authentication
function getBasicAuthorization({username, password}: URL) {
  if (!username && !password) {
    return undefined;
  }

  const credentials = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`;

  return `Basic ${Buffer.from(credentials).toString('base64')}`;
}

function withoutCredentials(url: URL) {
  const result = new URL(url.href);
  result.username = '';
  result.password = '';

  return result;
}
