;(() => {
	try {
		const theme = localStorage.getItem('themeCache')
		if (theme) {
			document.documentElement.dataset.theme = theme
			const link = document.createElement('link')
			link.id = 'theme-stylesheet'
			link.rel = 'stylesheet'
			link.href = `/common/theme/${encodeURIComponent(theme)}.css`
			document.head.appendChild(link)
		}
		if (!document.querySelector('meta[name="disable-custom-css"]')) {
			const css = localStorage.getItem('customCSSCache')
			if (css) {
				const style = document.createElement('style')
				style.id = 'custom-css-style'
				style.textContent = css
				document.head.appendChild(style)
			}
		}
	} catch { }
})()
