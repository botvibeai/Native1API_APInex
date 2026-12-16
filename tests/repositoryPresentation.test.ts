import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('package and docs declare Native1API identity and Node 22 baseline', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.name, 'native1api')
  assert.equal(pkg.type, 'module')
  assert.match(String(pkg.devDependencies?.['@types/node'] ?? ''), /^\^?22\./)

  const contributing = read('CONTRIBUTING.md')
  assert.match(contributing, /Node\.js >=22\.13\.0 and <23/)
  assert.match(contributing, /Native1API/)

  const guide = read('docs/DEPLOYMENT.md')
  assert.match(guide, /Node\.js 22\.x/)
})

test('README separates setup, branding, endpoints, and supported commands for Native1API', () => {
  const readme = read('README.md')
  assert.match(readme, /# Native1API \(Native1API\.com\)/)
  assert.match(readme, /\/v1\/chat\/completions/)
  assert.match(readme, /\/v1\/messages/)
  assert.match(readme, /\/v1\/responses/)
  assert.match(readme, /\/v1\/decisions/)
  assert.match(readme, /\/v1\/models/)
  assert.match(readme, /ADMIN_PASSWORD/)
  assert.match(readme, /GOOGLE_CLIENT_ID/)
  assert.match(readme, /https:\/\/native1api\.com/)
  assert.match(readme, /npm run dev/)
  assert.match(readme, /npm run build/)
  assert.match(readme, /npm test/)
  assert.doesNotMatch(readme, /APInexGate/i)
  assert.doesNotMatch(readme, /apinex\.bond/i)
})

test('production guide preserves API paths, isolates ingress, and uses online backups', () => {
  const guide = read('docs/DEPLOYMENT.md')
  assert.match(guide, /HOST=127\.0\.0\.1/)
  assert.match(guide, /NODE_ENV=production/)
  assert.match(guide, /ADMIN_ALLOWED_HOSTS=admin\.native1api\.com,native1api\.com/)
  assert.match(guide, /@backend path \/api \/api\/\* \/v1 \/v1\/\* \/i \/i\/\*/)
  assert.match(guide, /header_up -CF-Connecting-IP/)
  assert.match(guide, /flush_interval -1/)
  assert.match(guide, /\.backup/)
  assert.match(guide, /Restore only with the application stopped/)
  assert.match(guide, /source-reviewed deployment recipe/)
  assert.match(guide, /\/srv\/native1api\/app/)
  assert.match(guide, /\/var\/lib\/native1api/)
  assert.doesNotMatch(guide, /APInexGate/i)
  assert.doesNotMatch(guide, /apinex\.bond/i)
})

test('repository card is a 1280 by 640 PNG', () => {
  const image = readFileSync(new URL('../public/brand/social-preview-gateway.png', import.meta.url))
  assert.deepEqual(image.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  assert.equal(image.toString('ascii', 12, 16), 'IHDR')
  assert.equal(image.readUInt32BE(16), 1280)
  assert.equal(image.readUInt32BE(20), 640)
})

test('support, security, and repository docs use Native1API.com and private reporting channels', () => {
  const security = read('SECURITY.md')
  assert.match(security, /private reporting channel/i)
  assert.match(security, /support@native1api\.com/)
  assert.match(security, /https:\/\/native1api\.com\/terms/)
  assert.match(security, /https:\/\/native1api\.com\/privacy/)

  const support = read('SUPPORT.md')
  assert.match(support, /SECURITY\.md/)
  assert.match(support, /synthetic/i)
  assert.match(support, /session cookies/)
  assert.match(support, /database dumps/)
  assert.match(support, /support@native1api\.com/)
  assert.match(support, /https:\/\/native1api\.com\/docs/)

  const repoDocs = read('docs/REPOSITORY.md')
  assert.match(repoDocs, /Native1API\.com/)
  assert.match(repoDocs, /https:\/\/native1api\.com/)
  assert.match(repoDocs, /support@native1api\.com/)
  assert.ok(existsSync(new URL('../public/brand/mark.png', import.meta.url)))

  for (const doc of [security, support, repoDocs, read('CONTRIBUTING.md'), read('CHANGELOG.md')]) {
    assert.doesNotMatch(doc, /APInexGate/i)
    assert.doesNotMatch(doc, /apinex\.bond/i)
    assert.doesNotMatch(doc, /info@apinex/i)
  }
})
