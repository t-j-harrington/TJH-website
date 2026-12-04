import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightLlmsTxt from 'starlight-llms-txt';
import { RenderTemplateResult } from 'astro/runtime/server/render/astro/render-template.js';

// https://astro.build/config
export default defineConfig({
	site: 'https://tjharrington.co.uk',
	integrations: [
		starlight({
			title: 'Thomas James Harrington',
			plugins: [
				// Generates /llms.txt (an index of pages), /llms-full.txt (every page as Markdown) and /llms-small.txt
				// (a trimmed version) at build time, so LLMs can read the site. See https://llmstxt.org/.
				starlightLlmsTxt({
					projectName: 'Thomas James Harrington',
					description:
						'Portfolio of Thomas James Harrington, a technical writer and developer advocate with a background in SaaS, fintech, API documentation and Japanese-to-English translation.',
					// Strips the "Section titled …" anchor link Starlight adds after every heading.
					customSelectors: { all: ['.sl-anchor-link'] },
					optionalLinks: [
						{
							label: 'CV (PDF)',
							url: 'https://tjharrington.co.uk/thomas-harrington-cv.pdf',
							description: 'Thomas’s current CV.',
						},
					],
				}),
			],
			customCss: [
				// Variable fonts (all weights in one file each); applied via --sl-font / --sl-font-mono in custom.css.
				'@fontsource-variable/atkinson-hyperlegible-next/wght.css',
				'@fontsource-variable/atkinson-hyperlegible-next/wght-italic.css',
				'@fontsource-variable/atkinson-hyperlegible-mono/wght.css',
				'@fontsource-variable/atkinson-hyperlegible-mono/wght-italic.css',
				// Fallback for Japanese text (Atkinson has no CJK glyphs). Subset by unicode-range, so only downloaded when used.
				'@fontsource-variable/noto-sans-jp/wght.css',
				'./src/styles/custom.css'
			],
			logo: {
				light: './src/assets/th-logo-light.svg',
				dark: './src/assets/th-logo-dark.svg',
				replacesTitle: true,
			},
			favicon: './favicon.svg',
			social: [
				{ icon: 'github', label: 'GitHub', href: 'https://github.com/t-j-harrington' },
				{ icon: 'linkedin', label: 'LinkedIn', href: 'https://www.linkedin.com/in/thethomasharrington/' },
			],
			components: {
				// Gets rid of the Previous and Next tiles at the bottom of the page by replacing them with blank content.
				Pagination: './src/components/RemovePreviousNext.astro',
				// Adds a ProZ icon alongside the built-in GitHub/LinkedIn icons, since ProZ isn't a supported `social` platform.
				SocialIcons: './src/components/SocialIcons.astro',
				// Adds an optional scrolling line of roles (`heroRoles` frontmatter) between the hero title and tagline.
				Hero: './src/components/Hero.astro',
				// Replaces the Dark/Light/Auto dropdown with a compact icon button that cycles Auto → Light → Dark.
				ThemeSelect: './src/components/ThemeToggle.astro',
				// Makes sidebar group headings (e.g. "Portfolio", "Navro") link to the first page in their group.
				Sidebar: './src/components/Sidebar.astro'
			},
			sidebar: [
				{
					label: 'About me',
					items: [
						{slug: 'about-me/work-history'},
						{slug: 'about-me/education'},
						{slug: 'about-me/training'},
						{slug: 'about-me/cv'},
					],
					collapsed: true,
				},
				{
					label: 'Portfolio',
					items: [
						{
							label: 'Navro',
							items: [
								{slug: 'portfolio/navro/readme-redocly-migration'},
								{slug: 'portfolio/navro/country-docs-automation'},
								{slug: 'portfolio/navro/role-based-access-control'},
								{slug: 'portfolio/navro/openapi-spec-review'}
							],
							collapsed: true,
						},
						{
							label: 'TrueLayer',
							items: [
								{slug: 'portfolio/truelayer/information-architecture-review'},
								{slug: 'portfolio/truelayer/insomnia-collection'},
								{slug: 'portfolio/truelayer/integration-checklists'}
							],
							collapsed: true,
						},
						{
							label: 'Anaplan',
							items: [
								{slug: 'portfolio/anaplan/calculation-functions-project'},
								{slug: 'portfolio/anaplan/custom-views-documentation'}
							],
							collapsed: true,
						},
					]
				},
				{
					label: 'Projects',
					items: [
						{slug: 'projects/tanka-generator'}
					],
					collapsed: true,
				},
				{
					label: 'JA > EN Translation',
					items: [
						{slug: 'ja-en-translation/translation-services'},
						{slug: 'ja-en-translation/translation-contact-form'}
					],
					collapsed: true,
				},
			],
		}),
	],
});
