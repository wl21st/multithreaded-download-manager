const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const DEFAULT_MESSAGES = path.join(ROOT, 'src/_locales/en/messages.cson')
const GENERATED_DTS = path.join(ROOT, 'typings/generated/messages.d.ts')
const TEST_DIST = path.join(ROOT, '.test-dist')

function copyJsFiles(dir) {
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		const full = path.join(dir, entry.name)
		if (entry.isDirectory()) copyJsFiles(full)
		else if (entry.isFile() && entry.name.endsWith('.js')) {
			const rel = path.relative(ROOT, full)
			const dest = path.join(TEST_DIST, rel)
			fs.mkdirSync(path.dirname(dest), { recursive: true })
			fs.copyFileSync(full, dest)
		}
	}
}

if (process.argv.includes('--post')) {
	copyJsFiles(path.join(ROOT, 'src'))
	fs.writeFileSync(path.join(TEST_DIST, 'package.json'), JSON.stringify({ type: 'module' }) + '\n')
	process.exit(0)
}

fs.rmSync(TEST_DIST, { recursive: true, force: true })

fs.mkdirSync(path.dirname(GENERATED_DTS), { recursive: true })
let content = 'interface I18nMessages {\n'
for (const line of fs.readFileSync(DEFAULT_MESSAGES, 'utf-8').split(/\r|\n/)) {
	const [matched, key] = line.match(/^(\w+):\s*(?:#|$)/) || []
	if (matched) content += `\t${key}: string\n`
}
content += '}\n'
fs.writeFileSync(GENERATED_DTS, content, 'utf-8')
