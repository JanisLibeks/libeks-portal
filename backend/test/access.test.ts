import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair } from 'jose';
import { makeKeys, sign, API_AUD, PORTAL_AUD } from './helpers.js';

test('accepts a valid user token and lowercases the email', async () => {
  const { privateKey, verifier } = await makeKeys();
  const token = await sign(privateKey, { aud: PORTAL_AUD, email: 'Janis@Example.com' });
  assert.deepEqual(await verifier.verifyUser(token), { email: 'janis@example.com' });
});

test('rejects user token with wrong audience (e.g. service token used as user)', async () => {
  const { privateKey, verifier } = await makeKeys();
  const token = await sign(privateKey, { aud: API_AUD, email: 'janis@example.com' });
  await assert.rejects(verifier.verifyUser(token));
});

test('rejects token from another issuer', async () => {
  const { privateKey, verifier } = await makeKeys();
  const token = await sign(privateKey, { aud: PORTAL_AUD, email: 'a@b.c', iss: 'https://evil.cloudflareaccess.com' });
  await assert.rejects(verifier.verifyUser(token));
});

test('rejects expired token', async () => {
  const { privateKey, verifier } = await makeKeys();
  const token = await sign(privateKey, { aud: PORTAL_AUD, email: 'a@b.c', exp: Math.floor(Date.now() / 1000) - 60 });
  await assert.rejects(verifier.verifyUser(token));
});

test('rejects token signed by an unknown key', async () => {
  const { verifier } = await makeKeys();
  const other = await generateKeyPair('RS256');
  const token = await sign(other.privateKey, { aud: PORTAL_AUD, email: 'a@b.c' });
  await assert.rejects(verifier.verifyUser(token));
});

test('rejects user token without email claim', async () => {
  const { privateKey, verifier } = await makeKeys();
  const token = await sign(privateKey, { aud: PORTAL_AUD });
  await assert.rejects(verifier.verifyUser(token), /no email/);
});

test('service token must have API audience', async () => {
  const { privateKey, verifier } = await makeKeys();
  await verifier.verifyService(await sign(privateKey, { aud: API_AUD }));
  await assert.rejects(verifier.verifyService(await sign(privateKey, { aud: PORTAL_AUD })));
  await assert.rejects(verifier.verifyService(undefined));
});
