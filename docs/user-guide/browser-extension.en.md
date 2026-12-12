# Browser extension

**No extension installation is needed in WorldlineBox's built-in browser.** Open **Save to asset library** beside the address bar to choose a library/folder and save preferences. Right-click or drag web images/videos to save them, or use the side panel's native picker for a local image. See the [built-in browser guide](browser.en.md#save-to-an-asset-library) for steps and media limits. The installation instructions below apply to external browsers.

## Installation

The [extension in this repository](https://github.com/whoiswennie/WorldlineBox/tree/main/extension) saves images, video and audio from Chrome and Edge. These steps use the Windows development environment.

1. Clone [WorldlineBox](https://github.com/whoiswennie/WorldlineBox) with Git LFS enabled. Run `01-Setup-Environment.bat` in the project root to prepare dependencies.
2. Run `npm run extension:build` there. If npm is unavailable, add the Node.js directory under `.tools` matching `.nvmrc` to the current terminal's PATH. The output in `dist/extension/` should include `manifest.json`, scripts and icons.
3. Open `chrome://extensions` or `edge://extensions` and enable **Developer mode**.
4. Click **Load unpacked** and choose **`dist/extension/`**. The scripts in the source directory `extension/` are uncompiled.

After updating the source, run the build command again, reload the extension in your browser and refresh the web page.

## Usage

1. Start WorldlineBox and open a library.
2. The extension toolbar icon turns **colored** when connected and stays **gray** when not.
3. **Context-menu save**: right-click an image or video on a web page → “Save to WorldlineBox” → choose a target folder (recent saves/browses → separator → root → top-level folders; subfolders expand level by level).
4. **Drag-and-drop save**: drag an image and a tree-shaped save menu opens — hover `›` on a folder with children to enter its level, `‹` to go back, release outside the panel or press `Esc` to cancel.
5. A “Saving to WorldlineBox” bubble shows progress on the page.

### Options page

Right-click the extension icon → Options to toggle:

- Notifications (system notification for save results)
- Focus WorldlineBox after saving
- Reveal the saved asset in the library
- The drag-and-drop tree menu on web images/videos

## Troubleshooting

**“Cannot connect to WorldlineBox”**

Make sure WorldlineBox is running with a library open. Gray icon = disconnected; colored = connected.

**HTTP 403 when saving**

Check that the browser has loaded the current build and refresh the page. If downloads fail on a particular site, check that you can open the media while signed in to that site and that it allows downloads.

**The saved image is not visible in the library**

Check the “Reveal in library” option in the extension options page, and confirm the target folder you chose.

## Permissions and privacy

The extension uses web page access to show save menus and read the selected media URL. When you save an item, the browser downloads it from the source website and may include cookies and page referrer information. It hands the file to WorldlineBox over a local connection. The browser stores preferences and recent folders locally.
