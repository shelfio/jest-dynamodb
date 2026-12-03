jest.mock('child_process');

import {spawn} from 'child_process';
import {EventEmitter} from 'events';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'fs';
import {tmpdir} from 'os';
import {join} from 'path';
import {create} from 'tar';
import type {ChildProcess} from 'child_process';
import {launchDynamoDbLocal} from '../src/utils/dynamodb-local';

const fetchMock = jest.spyOn(globalThis, 'fetch');

jest.mocked(spawn).mockImplementation(() => {
  const child = Object.assign(new EventEmitter(), {pid: 123, kill: jest.fn()});
  process.nextTick(() => child.emit('spawn'));

  return child as unknown as ChildProcess;
});

let tempDir: string;
let installPath: string;

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock.mockReset().mockRejectedValue(new Error('Unexpected network request'));
  tempDir = mkdtempSync(join(tmpdir(), 'jest-dynamodb-test-'));
  installPath = join(tempDir, 'install');
});

afterEach(() => {
  rmSync(tempDir, {recursive: true, force: true});
});

it('should extract a local archive into installPath without a network request', async () => {
  const sourceDir = join(tempDir, 'source');
  mkdirSync(join(sourceDir, 'DynamoDBLocal_lib'), {recursive: true});
  writeFileSync(join(sourceDir, 'DynamoDBLocal.jar'), 'jar');
  writeFileSync(join(sourceDir, 'DynamoDBLocal_lib', 'sqlite4java.jar'), 'lib');
  const archivePath = join(tempDir, 'dynamodb_local.tar.gz');
  await create({file: archivePath, gzip: true, cwd: sourceDir}, [
    'DynamoDBLocal.jar',
    'DynamoDBLocal_lib',
  ]);

  await launchDynamoDbLocal(8000, ['-sharedDb'], {installPath, downloadUrl: archivePath});

  expect(readFileSync(join(installPath, 'DynamoDBLocal.jar'), 'utf8')).toEqual('jar');
  expect(readFileSync(join(installPath, 'DynamoDBLocal_lib', 'sqlite4java.jar'), 'utf8')).toEqual(
    'lib'
  );
  expect(fetchMock).not.toHaveBeenCalled();
});

it('should start java with the arguments of dynamodb-local when installPath has the jar', async () => {
  mkdirSync(installPath);
  writeFileSync(join(installPath, 'DynamoDBLocal.jar'), 'jar');

  await launchDynamoDbLocal(8123, ['-sharedDb'], {installPath});

  expect(fetchMock).not.toHaveBeenCalled();
  expect(spawn).toHaveBeenCalledWith(
    'java',
    [
      '-Xrs',
      '-Djava.library.path=./DynamoDBLocal_lib',
      '-jar',
      'DynamoDBLocal.jar',
      '-port',
      '8123',
      '-sharedDb',
      '-inMemory',
    ],
    {cwd: installPath, env: process.env, stdio: ['ignore', 'ignore', 'inherit']}
  );
});

it('should reject an unexpected status before java starts and not show the URL', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, {status: 404}));

  await expect(
    launchDynamoDbLocal(8000, ['-sharedDb'], {
      installPath,
      downloadUrl: 'https://mirror.example.com/dynamodb.tar.gz?X-Amz-Signature=secret',
    })
  ).rejects.toEqual(new Error('Cannot download DynamoDB Local: HTTP 404'));
  expect(spawn).not.toHaveBeenCalled();
});

it('should reject a downloadUrl that does not use HTTPS', async () => {
  await expect(
    launchDynamoDbLocal(8000, ['-sharedDb'], {
      installPath,
      downloadUrl: 'http://mirror.example.com/dynamodb.tar.gz',
    })
  ).rejects.toEqual(new Error('Cannot download DynamoDB Local: downloadUrl does not use HTTPS'));
  expect(fetchMock).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
});

it('should reject a redirect to a URL that does not use HTTPS', async () => {
  fetchMock.mockResolvedValueOnce(
    new Response(null, {status: 302, headers: {location: 'http://mirror.example.com/a.tar.gz'}})
  );

  await expect(
    launchDynamoDbLocal(8000, ['-sharedDb'], {
      installPath,
      downloadUrl: 'https://mirror.example.com/dynamodb.tar.gz',
    })
  ).rejects.toEqual(
    new Error('Cannot download DynamoDB Local: a redirect goes to a URL that does not use HTTPS')
  );
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(spawn).not.toHaveBeenCalled();
});

it('should reject after too many redirects', async () => {
  fetchMock.mockImplementation(() =>
    Promise.resolve(new Response(null, {status: 302, headers: {location: '/next.tar.gz'}}))
  );

  await expect(
    launchDynamoDbLocal(8000, ['-sharedDb'], {
      installPath,
      downloadUrl: 'https://mirror.example.com/dynamodb.tar.gz',
    })
  ).rejects.toEqual(new Error('Cannot download DynamoDB Local: too many redirects'));
  expect(fetchMock).toHaveBeenCalledTimes(6);
});

it('should send the credentials of downloadUrl as a Basic authorization header', async () => {
  fetchMock.mockResolvedValueOnce(new Response(null, {status: 404}));

  await expect(
    launchDynamoDbLocal(8000, ['-sharedDb'], {
      installPath,
      downloadUrl: 'https://user:p%40ss@mirror.example.com/dynamodb.tar.gz',
    })
  ).rejects.toThrow('HTTP 404');
  expect(fetchMock).toHaveBeenCalledWith('https://mirror.example.com/dynamodb.tar.gz', {
    headers: {authorization: 'Basic dXNlcjpwQHNz'},
    redirect: 'manual',
  });
});

it('should not send the credentials to another origin after a redirect', async () => {
  fetchMock
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: {location: 'https://cdn.example.com/dynamodb.tar.gz'},
      })
    )
    .mockResolvedValueOnce(new Response(null, {status: 404}));

  await expect(
    launchDynamoDbLocal(8000, ['-sharedDb'], {
      installPath,
      downloadUrl: 'https://user:p%40ss@mirror.example.com/dynamodb.tar.gz',
    })
  ).rejects.toThrow('HTTP 404');
  expect(fetchMock).toHaveBeenLastCalledWith('https://cdn.example.com/dynamodb.tar.gz', {
    headers: {},
    redirect: 'manual',
  });
  expect(existsSync(join(installPath, 'DynamoDBLocal.jar'))).toEqual(false);
});
