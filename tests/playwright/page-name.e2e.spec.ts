import { expect, test } from './invariantFixture'
import { installPoutineAppHarness } from './appHarness'

test.beforeEach(async ({ page }) => {
  await installPoutineAppHarness(page)
  await page.goto('/')
})

test('page detail panel exposes an editable name field with placeholder fallback', async ({ page }) => {
  await page.getByRole('navigation').getByRole('button', { name: /^Papers$/i }).click()
  await page.getByText('Playwright daily page').first().click()

  const region = page.getByRole('region', { name: /Playwright daily page/i }).last()
  await expect(region).toBeVisible()

  // The name renders via the shared SchemaFieldInput primitive (aria-label and placeholder "Paper Name").
  const nameInput = page.getByRole('textbox', { name: 'Name' }).last()
  await expect(nameInput).toHaveValue('Playwright daily page')
  await expect(nameInput).toHaveAttribute('placeholder', 'Paper Name')

  // Edits flow through.
  await nameInput.fill('Renamed page')
  await expect(nameInput).toHaveValue('Renamed page')

  // Cleared name shows the placeholder text (desktop), consistent with the schema-driven fallback.
  await nameInput.fill('')
  await expect(nameInput).toHaveValue('')
  await expect(nameInput).toHaveAttribute('placeholder', 'Paper Name')
})
