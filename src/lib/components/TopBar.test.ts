/**
 * Component tests for the top bar brand: the app logo exposes the current
 * application version through an accessible tooltip.
 */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/svelte'
import TopBar from './TopBar.svelte'

function renderTopBar() {
  return render(TopBar, {
    props: {
      repositoryName: 'repo',
      repositoryBranch: 'main',
      onsettings: () => {},
      onaction: () => {},
    },
  })
}

describe('TopBar', () => {
  it('exposes the application version in a tooltip on the logo', () => {
    renderTopBar()

    const tooltip = screen.getByRole('tooltip')
    // Injected at build/test time from package.json via vitest/vite define.
    expect(tooltip).toHaveTextContent(`Version ${__APP_VERSION__}`)
  })

  it('associates the tooltip with the logo for assistive technology', () => {
    renderTopBar()

    const logo = screen.getByRole('button', { name: /kilt app logo/i })
    const tooltip = screen.getByRole('tooltip')
    // The logo is focusable by default and points at the tooltip via
    // aria-describedby, so the version is announced on focus.
    expect(logo).toHaveAttribute('aria-describedby', tooltip.id)
  })
})
