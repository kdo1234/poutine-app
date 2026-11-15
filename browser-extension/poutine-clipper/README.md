# Poutine Clipper

Version: `0.1.14`

This WebExtension works from Chrome-compatible browsers and Safari Web Extensions. It sends page clips to the local Poutine app at `http://127.0.0.1:48735` by default. Poutine accepts clips only from this extension once it is paired: copy the pairing code from Poutine **Settings > Browser Clipper** into the extension options (**Pairing code**), then save. Change the permanent port in the browser's extension settings. The popup's hidden Local server section can also use a one-off port, or save that port permanently when **Save this port as the extension default** is checked.

The toolbar popup creates a Markdown note for the active page, includes any selected page text as a quote, captures a compressed screenshot, and can optionally create a task when Task is filled. The task owner is picked from the current Poutine vault's people (searched through Poutine as you type); typed text that names no single person stays unresolved and blocks the save until a person is picked or Owner is cleared.

## Chrome

1. Open `chrome://extensions`.
2. Enable Developer Mode.
3. Choose **Load unpacked**.
4. Select this exact folder: `browser-extension/poutine-clipper`.

Do not select the parent `browser-extension` folder. Chrome must be pointed at the folder that directly contains `manifest.json`.

To change the permanent local port, open the extension details page and choose **Extension options**.

## Safari

Install full Xcode first, then let Poutine create the Safari project from the app's **Install Safari Extension** dialog. If you need to run the converter manually:

```sh
sudo xcode-select --switch /Applications/Xcode.app/Contents/Developer
xcrun safari-web-extension-converter browser-extension/poutine-clipper --macos-only
```

Build and run the generated container app, then enable unsigned extensions before checking Safari Settings > Extensions:

1. Open Safari > Settings > Advanced.
2. Turn on Show features for web developers.
3. In the menu bar, open Develop.
4. Enable Allow Unsigned Extensions.
5. Quit and reopen Safari, then check Settings > Extensions again.

Enable Poutine Clipper in Safari Settings > Extensions, then allow it on the websites you want to clip.

To change the permanent local port, open Safari Settings > Extensions > Poutine Clipper and open the extension settings/options page.

## Version Rule

Whenever extension logic changes, update both `manifest.json` `version` and `VERSION`.
