#!/usr/bin/env node
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..')
const CHANGELOG_PATH = path.join(ROOT, 'CHANGELOG.md')
const RELEASE_META = path.join(ROOT, 'scripts/release-meta.cjs')
const COMMIT_RE = /^(feat|fix|perf|refactor|docs)(\([^)]*\))?(!)?:\s*(.+)$/i
const LEGACY_RE = /^(feat|fix|perf|refactor|docs)\b\s*(.*)$/i
const SECTION_BY_TYPE = { feat: 'Added', fix: 'Fixed', perf: 'Changed', refactor: 'Changed', docs: 'Changed' }
const SECTION_ORDER = ['Added', 'Changed', 'Fixed']

const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8' }).trim()
const git = (...args) => run('git', args)
const meta = (...args) => run('node', [RELEASE_META, ...args])

function bumpVersion(version, bump) {
	const [major, minor, patch] = version.split('.').map(Number)
	if (bump === 'major') return `${major + 1}.0.0`
	if (bump === 'minor') return `${major}.${minor + 1}.0`
	return `${major}.${minor}.${patch + 1}`
}

function parseCommit(message) {
	const subject = message.split('\n')[0].trim()
	const breaking = /^BREAKING CHANGE:/m.test(message)
	const match = subject.match(COMMIT_RE) || subject.match(LEGACY_RE)
	if (!match) return null
	const type = match[1].toLowerCase()
	const bang = Boolean(match[3])
	const description = (match[4] ?? match[2] ?? '').trim()
	if (!description) return null
	return { type, description, breaking: breaking || bang }
}

function collectCommits() {
	const lastTag = (() => {
		try {
			return git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*')
		} catch {
			return ''
		}
	})()
	const range = lastTag ? `${lastTag}..HEAD` : 'HEAD'
	const raw = git('log', '--format=%B%x1e', range)
	return raw
		.split('\x1e')
		.map(entry => entry.trim())
		.filter(Boolean)
		.map(parseCommit)
		.filter(Boolean)
}

function buildSection(version, commits) {
	const buckets = { Added: [], Changed: [], Fixed: [] }
	for (const commit of commits) {
		const section = SECTION_BY_TYPE[commit.type]
		if (section) buckets[section].push(`- ${commit.description.charAt(0).toUpperCase()}${commit.description.slice(1)}`)
	}
	const date = new Date().toISOString().slice(0, 10)
	const lines = [`## [${version}] - ${date}`, '']
	for (const name of SECTION_ORDER) {
		if (!buckets[name].length) continue
		lines.push(`### ${name}`, ...buckets[name], '')
	}
	return lines.join('\n')
}

function insertSection(section) {
	const raw = fs.readFileSync(CHANGELOG_PATH, 'utf8')
	const marker = '## [Unreleased]'
	const idx = raw.indexOf(marker)
	if (idx === -1) throw new Error('CHANGELOG.md is missing "## [Unreleased]"')
	const afterMarker = raw.indexOf('\n', idx) + 1
	const next = raw.slice(afterMarker).search(/^## \[/m)
	const insertAt = next === -1 ? raw.length : afterMarker + next
	const updated = raw.slice(0, insertAt) + section + '\n' + raw.slice(insertAt)
	fs.writeFileSync(CHANGELOG_PATH, updated)
}

function setOutput(name, value) {
	const file = process.env.GITHUB_OUTPUT
	if (file) fs.appendFileSync(file, `${name}=${value}\n`)
	console.log(`${name}=${value}`)
}

function main() {
	const commits = collectCommits()
	const bumps = commits.map(c => (c.breaking ? 'major' : c.type === 'feat' ? 'minor' : 'patch'))
	const releasable = commits.filter(c => SECTION_BY_TYPE[c.type])
	if (!releasable.length) {
		console.log('No releasable commits since last tag; skipping release PR.')
		setOutput('release', 'false')
		return
	}
	const bump = bumps.includes('major') ? 'major' : bumps.includes('minor') ? 'minor' : 'patch'
	const current = meta('version')
	const next = bumpVersion(current, bump)

	insertSection(buildSection(next, releasable))
	meta('set-version', next)
	meta('check-changelog', next)

	setOutput('release', 'true')
	setOutput('version', next)
	setOutput('bump', bump)
}

main()
