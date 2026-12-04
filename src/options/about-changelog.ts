export interface ChangelogSection {
	title: string
	items: string[]
}

export interface ChangelogRelease {
	version: string
	date: string | null
	sections: ChangelogSection[]
}

export interface ChangelogData {
	releases: ChangelogRelease[]
}

export interface ChangelogDOMNode {
	readonly firstChild: unknown
	className: string
	textContent: string | null
	appendChild(node: any): unknown
	removeChild(node: any): unknown
}

export interface ChangelogDOMDocument {
	createElement(tagName: string): ChangelogDOMNode
}

export type FetchLike = (url: string) => Promise<{
	ok: boolean
	json(): Promise<unknown>
}>

function clearNode(node: ChangelogDOMNode) {
	while (node.firstChild) {
		node.removeChild(node.firstChild)
	}
}

function isValidRelease(release: unknown): release is ChangelogRelease {
	if (!release || typeof release !== 'object') return false
	const candidate = release as Record<string, unknown>
	if (typeof candidate.version !== 'string' || !candidate.version.trim()) return false
	if (candidate.date !== null && candidate.date !== undefined && typeof candidate.date !== 'string') {
		return false
	}
	if (!Array.isArray(candidate.sections)) return false
	return true
}

export function renderChangelog(
	container: ChangelogDOMNode,
	data: unknown,
	fallbackMessage: string,
	doc: ChangelogDOMDocument = document
): boolean {
	clearNode(container)

	const rawReleases =
		data && typeof data === 'object' && Array.isArray((data as Record<string, unknown>).releases)
			? (data as { releases: unknown[] }).releases
			: []

	const releases = rawReleases.filter(isValidRelease).filter(release =>
		release.sections.some(section =>
			section && typeof section === 'object' && Array.isArray(section.items) && section.items.length > 0
		)
	)

	if (releases.length === 0) {
		const empty = doc.createElement('p')
		empty.className = 'about-changelog-empty'
		empty.textContent = fallbackMessage
		container.appendChild(empty)
		return false
	}

	for (const release of releases) {
		const article = doc.createElement('section')
		article.className = 'changelog-release'

		const header = doc.createElement('h4')
		header.className = 'changelog-release-header'

		const versionEl = doc.createElement('span')
		versionEl.className = 'changelog-version'
		versionEl.textContent = release.version
		header.appendChild(versionEl)

		if (release.date) {
			const dateEl = doc.createElement('span')
			dateEl.className = 'changelog-date'
			dateEl.textContent = release.date
			header.appendChild(dateEl)
		}

		article.appendChild(header)

		for (const section of release.sections) {
			if (!section || !Array.isArray(section.items) || section.items.length === 0) continue

			if (section.title) {
				const titleEl = doc.createElement('h5')
				titleEl.className = 'changelog-section-title'
				titleEl.textContent = section.title
				article.appendChild(titleEl)
			}

			const list = doc.createElement('ul')
			list.className = 'changelog-items'
			for (const item of section.items) {
				if (typeof item !== 'string' || !item.trim()) continue
				const li = doc.createElement('li')
				li.className = 'changelog-item'
				li.textContent = item
				list.appendChild(li)
			}
			article.appendChild(list)
		}

		container.appendChild(article)
	}

	return true
}

export async function loadAndRenderChangelog(
	container: ChangelogDOMNode,
	url: string,
	fallbackMessage: string,
	fetchImpl: FetchLike = fetch,
	doc: ChangelogDOMDocument = document
): Promise<boolean> {
	try {
		const response = await fetchImpl(url)
		if (!response || !response.ok) {
			return renderChangelog(container, null, fallbackMessage, doc)
		}
		const data = await response.json()
		return renderChangelog(container, data, fallbackMessage, doc)
	} catch {
		return renderChangelog(container, null, fallbackMessage, doc)
	}
}
