/** Manifest, metadata, and dependency hygiene for the bundle. */

import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const ROOT = new URL('../', import.meta.url).pathname

/** Read one package file as text. */
function readText(relative) {
  return readFile(join(ROOT, relative), 'utf8')
}

/** Read and parse one JSON file. */
async function readJson(relative) {
  return JSON.parse(await readText(relative))
}

test('the manifest declares a bundle patch and exports its display resources', async () => {
  const manifest = await readJson('package.json')
  assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(existsSync(join(ROOT, 'cordis.patch.yml')))
  assert.equal(manifest.exports['./icon'], './icon.svg')
  assert.equal(manifest.exports['./locale/*.json'], './locale/*.json')
  for (const entry of ['index.js', 'src', 'cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg', 'README.md', 'README.ru.md']) {
    assert.ok(manifest.files.includes(entry), `files must list ${entry}`)
  }
})

test('the manifest ships the client half beside the Host half', async () => {
  const manifest = await readJson('package.json')
  assert.equal(manifest.exports['./client'], './client.js')
  assert.ok(manifest.files.includes('client.js'))
  assert.equal(manifest.dsh.client.platform, 'web')
  assert.ok(existsSync(join(ROOT, 'client.js')), 'client.js must exist')
})

test('the patch inserts one row whose id and module name agree', async () => {
  const patch = await readText('cordis.patch.yml')
  const manifest = await readJson('package.json')
  assert.match(patch, /^\s*-\s*insert:/mu)
  assert.match(patch, /id: video-frames/u)
  assert.ok(patch.includes(`name: '${manifest.name}'`), 'patch must insert the package itself')
})

test('both locales carry a title, a description, and an existing detail document', async () => {
  for (const locale of ['en', 'ru']) {
    const dictionary = await readJson(`locale/${locale}.json`)
    assert.ok(dictionary.meta.title.length > 0)
    assert.ok(dictionary.meta.description.length > 20)
    const detail = dictionary.meta.detail
    assert.ok(existsSync(join(ROOT, detail)), `${locale} detail document must exist`)

    const document = await readText(detail)
    const imageLines = document.trim().split('\n')
    assert.equal(imageLines.length, 1, `${detail} may hold exactly one image line`)
    const image = /!\[[^\]]+\]\(([^)]+)\)/u.exec(imageLines[0])
    assert.ok(image !== null, `${detail} must reference one image with alt text`)
    const imagePath = image[1]
    assert.ok(!imagePath.startsWith('/'), 'detail image must stay inside the package')
    assert.ok(existsSync(join(ROOT, 'docs', imagePath)), 'detail image must exist beside the document')
  }
})

test('the icon is a self-contained 36 by 36 SVG without foreign content', async () => {
  const icon = await readText('icon.svg')
  assert.match(icon, /viewBox="0 0 36 36"/u)
  assert.match(icon, /width="36"/u)
  assert.match(icon, /height="36"/u)
  for (const forbidden of ['<style', '<text', '<image', '<foreignObject', '<script', 'href="http']) {
    assert.ok(!icon.includes(forbidden), `icon must not contain ${forbidden}`)
  }
})

test('the tool schemas stay inside the registry-supported JSON Schema subset', async () => {
  const { assertObjectJsonSchema } = await import('@deepseek-ai/dsh-tools')
  const { createToolDefinition, OUTPUT_SCHEMA } = await import('../index.js')
  const { ctx } = await import('./support/doubles.mjs').then(module => module.createFakeCtx())
  const definition = createToolDefinition(ctx, {})
  assertObjectJsonSchema(definition.parameters)
  assertObjectJsonSchema(OUTPUT_SCHEMA)
  assert.equal(typeof definition.output.render, 'function')
  assert.equal(definition.name, 'video_frames')
})

test('every bare import is declared or supplied by the Harness runtime', async () => {
  const manifest = await readJson('package.json')
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ])
  const files = ['index.js', ...(await readdir(join(ROOT, 'src'))).filter(name => name.endsWith('.js')).map(name => `src/${name}`)]
  const offenders = []
  for (const file of files) {
    const source = await readText(file)
    const specifiers = [...source.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/gu)].map(match => match[1])
    for (const specifier of specifiers) {
      if (specifier.startsWith('node:') || specifier.startsWith('.') || specifier.startsWith('/')) continue
      if (specifier.startsWith('@deepseek-ai/dsh-')) continue
      if (declared.has(specifier)) continue
      offenders.push(`${file}: ${specifier}`)
    }
  }
  assert.deepEqual(offenders, [])
})

test('the source tree stays JavaScript-checkable and free of browser imports', async () => {
  const files = ['index.js', ...(await readdir(join(ROOT, 'src'))).filter(name => name.endsWith('.js')).map(name => `src/${name}`)]
  for (const file of files) {
    const source = await readText(file)
    assert.ok(!/from\s+['"]@deepseek-ai\/dsh-client-/u.test(source), `${file} must not import client packages`)
  }
})
