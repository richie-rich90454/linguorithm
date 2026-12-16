# Browser extension

The extension runs the same local engine over any text field on any page. It is a companion to the application, not a replacement: the application has the full essay laboratory, practice, and progress views.

## What it does

1. Click the Linguorithm toolbar action on a page.
2. Focus a text area, text input, or editable region.
3. Start typing. After a 600 ms pause the extension underlines findings and opens a compact panel.
4. Each panel entry shows the category, certainty, title, explanation, and the proposed correction.
5. Choose **Apply** to accept a correction, or close the panel with `Escape`.

## Permissions

The manifest requests only `activeTab`, `scripting`, and `storage`.

- There are no host permissions and no content scripts declared in the manifest.
- The content script is injected only after you click the toolbar action on that tab.
- There is no background network activity, no analytics, and no remote fonts.
- Your text is never stored or transmitted; the panel reads the field in the page and writes only when you choose Apply.

## Build it

```sh
make extension
```

The build writes `apps/extension/dist`. Load it as an unpacked extension:

1. Open `chrome://extensions` (or `edge://extensions`).
2. Enable developer mode.
3. Choose **Load unpacked** and select `apps/extension/dist`.

Firefox support requires a signed package for permanent installation; the manifest targets Chromium-based browsers.

## Limits

- The panel works on plain text fields and simple editable regions. Rich editors with heavy DOM structure can shift the visual position of underlines.
- The extension carries the same detector accuracy as the application. Treat its findings as review prompts, not authority. See the [benchmark](/benchmark).
- The bundle is about 343 kB (86 kB gzip), because it contains the full engine.
