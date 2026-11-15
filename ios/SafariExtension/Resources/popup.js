// Poutine Safari Extension — popup script
// Captures current page metadata and sends to background for native handoff.

const saveBtn = document.getElementById('saveBtn')
const noteText = document.getElementById('noteText')
const taskTitle = document.getElementById('taskTitle')
const pageUrlEl = document.getElementById('pageUrl')
const statusEl = document.getElementById('status')

// Populate current page URL in the popup header
browser.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  if (tab?.url) pageUrlEl.textContent = tab.url
})

saveBtn.addEventListener('click', async () => {
  saveBtn.disabled = true
  statusEl.textContent = ''
  statusEl.className = 'status'

  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true })
    if (!tab?.id) throw new Error('No active tab')

    // Ask content script for selected text
    let selectedText = ''
    try {
      const [result] = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        func: () => window.getSelection()?.toString() ?? '',
      })
      selectedText = result?.result ?? ''
    } catch (_) {
      // best-effort: scripting is not allowed on this page, so selected text is skipped
    }

    const task = taskTitle.value.trim()
    const payload = {
      action: 'clip',
      url: tab.url ?? '',
      title: tab.title ?? '',
      selectedText,
      note: noteText.value.trim(),
      asTask: task.length > 0,
      task,
    }

    const result = await browser.runtime.sendMessage({ type: 'clip', payload })
    if (!result?.ok) {
      // Kept in the extension and retried with the next clip.
      throw new Error(result?.error ? `Not saved yet (${result.error}) — it will be retried.` : 'Not saved yet — it will be retried.')
    }
    statusEl.textContent = 'Saved to Poutine'
    statusEl.className = 'status'
    setTimeout(() => window.close(), 800)
  } catch (err) {
    statusEl.textContent = err instanceof Error ? err.message : 'Failed to save'
    statusEl.className = 'status error'
    saveBtn.disabled = false
  }
})
